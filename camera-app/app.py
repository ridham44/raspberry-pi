#!/usr/bin/env python3
"""Raspberry Pi camera web app: live MJPEG view, snapshots, motion detection, object detection, gallery."""
import logging
import os
import re
import threading
import time
from collections import Counter, deque
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np
import yaml
from flask import Flask, Response, abort, jsonify, redirect, render_template, send_from_directory, url_for

BASE = Path(__file__).resolve().parent
CFG = yaml.safe_load((BASE / os.environ.get("CAMERA_APP_CONFIG", "config.yaml")).read_text())
CAM, MOT, STO, SRV = CFG["camera"], CFG["motion"], CFG["storage"], CFG["server"]
DET = CFG.get("detection", {"enabled": False})
CNT = CFG.get("counting", {"enabled": False})

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("camera-app")
logging.getLogger("werkzeug").setLevel(logging.WARNING)

PHOTO_DIR = Path(STO["photo_dir"])
THUMB_DIR = PHOTO_DIR / ".thumbs"
THUMB_DIR.mkdir(parents=True, exist_ok=True)
NAME_RE = re.compile(r"^[\w\-]+\.jpg$")
ROTATE = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}.get(
    int(CAM.get("rotate", 0)))


# ---------------------------------------------------------------- camera sources
class PiCamera:
    def __init__(self):
        from picamera2 import Picamera2
        self.cam = Picamera2()
        cfg = self.cam.create_video_configuration(
            main={"size": (CAM["width"], CAM["height"]), "format": "RGB888"},
            controls={"FrameRate": float(CAM["fps"])})
        self.cam.configure(cfg)
        self.cam.start()

    def read(self):
        return self.cam.capture_array()  # RGB888 in picamera2 is BGR byte order

    def close(self):
        try:
            self.cam.stop(); self.cam.close()
        except Exception:
            pass


class UsbCamera:
    def __init__(self):
        self.cap = cv2.VideoCapture(int(CAM["usb_device"]), cv2.CAP_V4L2)
        if not self.cap.isOpened():
            raise RuntimeError(f"cannot open /dev/video{CAM['usb_device']}")
        self.cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, CAM["width"])
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, CAM["height"])
        self.cap.set(cv2.CAP_PROP_FPS, CAM["fps"])

    def read(self):
        ok, frame = self.cap.read()
        if not ok:
            raise RuntimeError("USB camera read failed")
        return frame

    def close(self):
        self.cap.release()


class StreamCamera:
    """Minimal MJPEG-over-HTTP reader (no ffmpeg needed): finds JPEG markers in the byte stream."""

    def __init__(self):
        import urllib.request
        self.resp = urllib.request.urlopen(CAM["stream_url"], timeout=10)
        self.buf = b""

    def read(self):
        while True:
            a = self.buf.find(b"\xff\xd8")
            b = self.buf.find(b"\xff\xd9", a + 2) if a != -1 else -1
            if a != -1 and b != -1:
                jpg, self.buf = self.buf[a:b + 2], self.buf[b + 2:]
                frame = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if frame is None:
                    continue
                if frame.shape[1] != CAM["width"] or frame.shape[0] != CAM["height"]:
                    frame = cv2.resize(frame, (CAM["width"], CAM["height"]))
                return frame
            chunk = self.resp.read(16384)
            if not chunk:
                raise RuntimeError("stream closed by server")
            self.buf += chunk
            if len(self.buf) > 4_000_000:
                self.buf = self.buf[-1_000_000:]

    def close(self):
        try:
            self.resp.close()
        except Exception:
            pass


SOURCES = {"picamera2": PiCamera, "usb": UsbCamera, "stream": StreamCamera}


# ---------------------------------------------------------------- shared state
class State:
    def __init__(self):
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.frame = None          # latest raw BGR frame
        self.jpeg = None           # latest annotated JPEG for live view
        self.seq = 0
        self.error = "starting..."
        self.fps = 0.0
        self.motion_enabled = bool(MOT["enabled"])
        self.draw_boxes = bool(MOT["draw_boxes"])
        self.motion_now = False
        self.last_motion_save = 0.0
        # object detection
        self.detect_enabled = bool(DET.get("enabled", False))
        self.detector_error = None
        self.dets = []             # latest detections
        self.det_ms = 0.0
        self.events = deque(maxlen=50)
        self.event_id = 0
        self.last_seen = {}        # label -> last time seen
        self.last_det_save = {}    # label -> last time a photo was saved


S = State()

COUNTER = None
if CNT.get("enabled"):
    from counter import DoorCounter
    COUNTER = DoorCounter(BASE / CNT.get("data_dir", "counting"), CNT["doors"], margin=CNT.get("margin", 0.05))


def error_jpeg(msg):
    img = np.zeros((CAM["height"], CAM["width"], 3), np.uint8)
    cv2.putText(img, "CAMERA ERROR", (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 255), 2)
    y = 90
    for i in range(0, len(msg), 45):
        cv2.putText(img, msg[i:i + 45], (20, y), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
        y += 24
    cv2.putText(img, f"retrying every {CAM['retry_seconds']}s", (20, y + 20),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 200, 255), 1)
    return cv2.imencode(".jpg", img)[1].tobytes()


# ---------------------------------------------------------------- photos & storage
def save_photo(frame, prefix):
    name = f"{prefix}_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')[:-3]}.jpg"
    cv2.imwrite(str(PHOTO_DIR / name), frame, [cv2.IMWRITE_JPEG_QUALITY, int(STO["photo_quality"])])
    h, w = frame.shape[:2]
    thumb = cv2.resize(frame, (160, int(160 * h / w)))
    cv2.imwrite(str(THUMB_DIR / name), thumb, [cv2.IMWRITE_JPEG_QUALITY, 70])
    log.info("saved %s", name)
    enforce_limits()
    return name


def list_photos():
    return sorted(PHOTO_DIR.glob("*.jpg"), key=lambda p: p.stat().st_mtime, reverse=True)


def delete_photo(name):
    for d in (PHOTO_DIR, THUMB_DIR):
        try:
            (d / name).unlink()
        except FileNotFoundError:
            pass


def enforce_limits():
    photos = list_photos()
    total = sum(p.stat().st_size for p in photos)
    max_bytes = STO["max_mb"] * 1024 * 1024
    while photos and (len(photos) > STO["max_photos"] or total > max_bytes):
        old = photos.pop()
        total -= old.stat().st_size
        delete_photo(old.name)
        log.info("storage limit: deleted %s", old.name)


# ---------------------------------------------------------------- object detection loop
def detection_loop():
    """Runs the detector on the newest frame as fast as the CPU allows (independent of the live view)."""
    from detector import YoloxDetector, draw
    try:
        det = YoloxDetector(BASE / DET["model"], input_size=DET.get("input_size", 640),
                            confidence=DET.get("confidence", 0.5), nms=DET.get("nms", 0.45),
                            swap_rb=DET.get("swap_rb", False), threads=DET.get("threads", 4))
        log.info("object detector loaded: %s", DET["model"])
    except Exception as e:
        S.detector_error = f"cannot load model: {e}"
        log.error(S.detector_error)
        return
    save_on = set(DET.get("save_on", []))
    announce_after = float(DET.get("announce_after_seconds", 10))
    cooldown = float(DET.get("save_cooldown_seconds", 30))
    last_seq = -1
    while True:
        if not S.detect_enabled or S.frame is None or S.seq == last_seq:
            S.dets = [] if not S.detect_enabled else S.dets
            time.sleep(0.2)
            continue
        last_seq, frame = S.seq, S.frame
        t = time.time()
        try:
            dets = det.detect(frame)
            if DET.get("classes"):                       # e.g. [person] = only detect people
                dets = [d for d in dets if d["label"] in DET["classes"]]
        except Exception as e:
            S.detector_error = f"detection failed: {e}"
            log.exception("detection failed")
            time.sleep(2)
            continue
        S.det_ms, S.dets, S.detector_error = (time.time() - t) * 1000, dets, None
        if COUNTER is not None:
            h, w = frame.shape[:2]
            for ev in COUNTER.update([d["box"] for d in dets if d["label"] == "person"], w, h):
                log.info("COUNT: person %s at %s (track #%d)", ev["dir"].upper(), ev["door"], ev["id"])
                if CLOUD:
                    CLOUD.crossing(ev)
        now = time.time()
        for label, n in Counter(d["label"] for d in dets).items():
            # "new" = not seen during the last announce_after seconds -> tell the user
            if now - S.last_seen.get(label, 0) > announce_after:
                S.event_id += 1
                best = max(d["conf"] for d in dets if d["label"] == label)
                S.events.appendleft({"id": S.event_id, "time": datetime.now().strftime("%H:%M:%S"),
                                     "label": label, "count": n, "conf": best})
                log.info("DETECTED: %d x %s (%.0f%%)", n, label, best * 100)
                if label in save_on and now - S.last_det_save.get(label, 0) >= cooldown:
                    S.last_det_save[label] = now
                    save_photo(draw(frame.copy(), [d for d in dets if d["label"] == label]),
                               f"detect_{label.replace(' ', '-')}")
            S.last_seen[label] = now


# ---------------------------------------------------------------- capture loop
def detect_motion(prev, gray):
    diff = cv2.absdiff(prev, gray)
    th = cv2.threshold(diff, int(MOT["sensitivity"]), 255, cv2.THRESH_BINARY)[1]
    th = cv2.dilate(th, None, iterations=2)
    contours = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    return [cv2.boundingRect(c) for c in contours if cv2.contourArea(c) >= MOT["min_area"]]


def capture_loop():
    from detector import draw
    blur = int(MOT["blur"]) | 1
    interval = 1.0 / max(1, CAM["fps"])
    q = [cv2.IMWRITE_JPEG_QUALITY, int(CAM["jpeg_quality"])]
    while True:
        cam = None
        try:
            log.info("opening camera source '%s'", CAM["source"])
            cam = SOURCES[CAM["source"]]()
            prev, n, t0 = None, 0, time.time()
            while True:
                start = time.time()
                frame = cam.read()
                if ROTATE is not None:
                    frame = cv2.rotate(frame, ROTATE)
                gray = cv2.GaussianBlur(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (blur, blur), 0)
                boxes = detect_motion(prev, gray) if (S.motion_enabled and prev is not None) else []
                prev = gray
                S.motion_now = bool(boxes)
                if boxes and time.time() - S.last_motion_save >= MOT["cooldown_seconds"]:
                    S.last_motion_save = time.time()
                    save_photo(frame, "motion")
                view = frame
                dets = S.dets if S.detect_enabled else []
                if (boxes and S.draw_boxes) or dets or COUNTER is not None:
                    view = frame.copy()
                    if S.draw_boxes:
                        for x, y, w, h in boxes:
                            cv2.rectangle(view, (x, y), (x + w, y + h), (0, 255, 0), 1)
                    draw(view, dets)
                    if COUNTER is not None:
                        COUNTER.draw(view)
                jpg = cv2.imencode(".jpg", view, q)[1].tobytes()
                with S.cond:
                    S.frame, S.jpeg, S.error = frame, jpg, None
                    S.seq += 1
                    S.cond.notify_all()
                n += 1
                if time.time() - t0 >= 2:
                    S.fps, n, t0 = n / (time.time() - t0), 0, time.time()
                time.sleep(max(0, interval - (time.time() - start)))
        except Exception as e:
            msg = f"{CAM['source']}: {e}"
            log.error("camera error: %s", msg)
            with S.cond:
                S.error, S.frame, S.fps = msg, None, 0.0
                S.jpeg = error_jpeg(msg)
                S.seq += 1
                S.cond.notify_all()
        finally:
            if cam:
                cam.close()
        time.sleep(CAM["retry_seconds"])


# ---------------------------------------------------------------- web
app = Flask(__name__)


def cpu_temp():
    try:
        return round(int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000, 1)
    except Exception:
        return None


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/video")
def video():
    def gen():
        last = -1
        while True:
            with S.cond:
                S.cond.wait_for(lambda: S.seq != last, timeout=10)
                last, jpg = S.seq, S.jpeg
            if jpg:
                yield b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + \
                      str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n"
    return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")


@app.route("/api/status")
def status():
    counts = Counter(d["label"] for d in S.dets) if S.detect_enabled else {}
    return jsonify(source=CAM["source"], fps=round(S.fps, 1), error=S.error,
                   motion_enabled=S.motion_enabled, draw_boxes=S.draw_boxes, motion_now=S.motion_now,
                   detect_enabled=S.detect_enabled, detector_error=S.detector_error,
                   det_ms=round(S.det_ms), objects=dict(counts), events=list(S.events)[:15],
                   photos=len(list_photos()), cpu_temp=cpu_temp(),
                   resolution=f"{CAM['width']}x{CAM['height']}")


@app.route("/api/snapshot", methods=["POST"])
def snapshot():
    frame = S.frame
    if frame is None:
        return jsonify(ok=False, error=S.error or "no frame"), 503
    return jsonify(ok=True, name=save_photo(frame, "snap"))


@app.route("/api/toggle/<what>", methods=["POST"])
def toggle(what):
    if what == "motion":
        S.motion_enabled = not S.motion_enabled
    elif what == "boxes":
        S.draw_boxes = not S.draw_boxes
    elif what == "detect":
        S.detect_enabled = not S.detect_enabled
    else:
        abort(404)
    return status()


@app.route("/api/count")
def count_status():
    if COUNTER is None:
        return jsonify(enabled=False)
    return jsonify(enabled=True, **COUNTER.summary())


@app.route("/api/count/reset", methods=["POST"])
def count_reset():
    if COUNTER:
        COUNTER.reset()
        if CLOUD:
            CLOUD.reset()
    return count_status()


@app.route("/api/door/<int:idx>", methods=["POST"])
def door_set(idx):
    from flask import request
    if COUNTER is None or not 0 <= idx < len(COUNTER.doors):
        abort(404)
    j = request.get_json(force=True)
    vals = [min(1.0, max(0.0, float(j[k]))) for k in ("x1", "y1", "x2", "y2")]
    COUNTER.set_door(idx, *vals)
    return count_status()


@app.route("/api/door/<int:idx>/flip", methods=["POST"])
def door_flip(idx):
    if COUNTER is None or not 0 <= idx < len(COUNTER.doors):
        abort(404)
    COUNTER.flip(idx)
    return count_status()


@app.route("/gallery")
def gallery():
    return render_template("gallery.html", photos=[p.name for p in list_photos()])


@app.route("/photos/<name>")
def photo(name):
    if not NAME_RE.match(name):
        abort(404)
    return send_from_directory(PHOTO_DIR, name)


@app.route("/thumbs/<name>")
def thumb(name):
    if not NAME_RE.match(name):
        abort(404)
    if not (THUMB_DIR / name).exists() and (PHOTO_DIR / name).exists():
        img = cv2.imread(str(PHOTO_DIR / name))
        h, w = img.shape[:2]
        cv2.imwrite(str(THUMB_DIR / name), cv2.resize(img, (160, int(160 * h / w))))
    return send_from_directory(THUMB_DIR, name)


@app.route("/delete/<name>", methods=["POST"])
def delete(name):
    if NAME_RE.match(name):
        delete_photo(name)
    return redirect(url_for("gallery"))


CLOUD = None


def start_cloud():
    """Starts Supabase sync if cloud.yaml exists next to app.py."""
    global CLOUD
    cfg = BASE / "cloud.yaml"
    if not cfg.exists():
        log.info("cloud sync off (no cloud.yaml)")
        return
    try:
        from cloud_sync import CloudSync

        def status_fn():
            objs = Counter(d["label"] for d in S.dets) if S.detect_enabled else {}
            return {"fps": round(S.fps, 1), "cpu_temp": cpu_temp(), "source": CAM["source"],
                    "error": S.error or S.detector_error, "objects": dict(objs)}

        CLOUD = CloudSync(cfg, status_fn, lambda: COUNTER.summary() if COUNTER else None)
    except Exception:
        log.exception("cloud sync failed to start (app keeps running)")


if __name__ == "__main__":
    enforce_limits()
    start_cloud()
    threading.Thread(target=capture_loop, daemon=True).start()
    if DET.get("enabled") is not None and DET.get("model"):
        threading.Thread(target=detection_loop, daemon=True).start()
    app.run(host=SRV["host"], port=int(SRV["port"]), threaded=True)
