#!/usr/bin/env python3
"""Record a video from the Pi camera and label objects in real time (YOLOX, COCO 80 classes).

Run on the Pi:
    cd ~/RASPI2/camera-app
    python3 detect_video.py                 # 3 minutes (default)
    python3 detect_video.py --minutes 5     # 5 minutes
    python3 detect_video.py --seconds 20    # quick test
Stop early with Ctrl+C (the video is still saved).

Output: ~/RASPI2/videos/detect_<date_time>.mp4  (+ .log with all detections)
"""
import argparse
import logging
import signal
import sys
import threading
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

import cv2

from detector import YoloxDetector, draw

BASE = Path(__file__).resolve().parent

p = argparse.ArgumentParser(description="Record video with live object labels")
p.add_argument("--minutes", type=float, default=3, help="recording length in minutes (default 3, max 10)")
p.add_argument("--seconds", type=float, help="recording length in seconds (overrides --minutes)")
p.add_argument("--width", type=int, default=1296, help="capture width (1296x972 = full sensor, widest view)")
p.add_argument("--height", type=int, default=972)
p.add_argument("--rotate", type=int, default=0, choices=[0, 90, 180, 270],
               help="rotate picture clockwise by this many degrees (default 0)")
p.add_argument("--fps", type=int, default=15, help="video frame rate")
p.add_argument("--conf", type=float, default=0.45, help="minimum confidence 0-1 (default 0.45)")
p.add_argument("--out", default=str(Path.home() / "RASPI2" / "videos"), help="output folder")
args = p.parse_args()
ROT = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}.get(args.rotate)
out_w, out_h = (args.height, args.width) if args.rotate in (90, 270) else (args.width, args.height)

duration = args.seconds if args.seconds else min(args.minutes, 10) * 60
out_dir = Path(args.out)
out_dir.mkdir(parents=True, exist_ok=True)
stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
video_path = out_dir / f"detect_{stamp}.mp4"
log_path = out_dir / f"detect_{stamp}.log"

logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s", datefmt="%H:%M:%S",
                    handlers=[logging.StreamHandler(sys.stdout), logging.FileHandler(log_path)])
log = logging.getLogger()
logging.getLogger("picamera2").setLevel(logging.WARNING)

# ------------------------------------------------------------------ camera
from libcamera import controls  # noqa: E402
from picamera2 import Picamera2  # noqa: E402

log.info("Starting camera %dx%d @ %d fps, rotate %d ...", args.width, args.height, args.fps, args.rotate)
cam = Picamera2()
cfg = cam.create_video_configuration(
    raw={"size": (1296, 972)},          # full-sensor (binned) mode = widest field of view, no crop
    main={"size": (args.width, args.height), "format": "RGB888"},
    controls={
        "FrameRate": float(args.fps),
        "AeExposureMode": controls.AeExposureModeEnum.Short,   # faster shutter = less motion blur
        "NoiseReductionMode": controls.draft.NoiseReductionModeEnum.HighQuality,
        "Sharpness": 1.5,
    })
cam.configure(cfg)
cam.start()
time.sleep(1.5)  # let exposure / white balance settle

writer = cv2.VideoWriter(str(video_path), cv2.VideoWriter_fourcc(*"mp4v"), args.fps, (out_w, out_h))
if not writer.isOpened():
    video_path = video_path.with_suffix(".avi")
    writer = cv2.VideoWriter(str(video_path), cv2.VideoWriter_fourcc(*"MJPG"), args.fps, (out_w, out_h))

# ------------------------------------------------------------------ detection thread
log.info("Loading YOLOX model ...")
det = YoloxDetector(BASE / "models" / "yolox_s.onnx", confidence=args.conf)
latest = {"frame": None, "seq": 0}
result = {"dets": [], "ms": 0.0}
stop = threading.Event()
seen_total = Counter()          # how many detection rounds each object appeared in
first_seen, last_seen = {}, {}


def detection_loop():
    last_seq, present = -1, set()
    while not stop.is_set():
        if latest["seq"] == last_seq or latest["frame"] is None:
            time.sleep(0.01)
            continue
        last_seq, frame = latest["seq"], latest["frame"]
        t = time.time()
        dets = det.detect(frame)
        result["dets"], result["ms"] = dets, (time.time() - t) * 1000
        now = time.time() - t_start
        counts = Counter(d["label"] for d in dets)
        for label, n in counts.items():
            seen_total[label] += 1
            first_seen.setdefault(label, now)
            last_seen[label] = now
            if label not in present:
                best = max(d["conf"] for d in dets if d["label"] == label)
                log.info("[%6.1fs]  NEW   %d x %-14s (%d%%)", now, n, label, best * 100)
        for label in present - set(counts):
            log.info("[%6.1fs]  GONE  %s", now, label)
        present = set(counts)


signal.signal(signal.SIGINT, lambda *_: stop.set())
t_start = time.time()
threading.Thread(target=detection_loop, daemon=True).start()
log.info("RECORDING %.0f s -> %s   (Ctrl+C to stop early)", duration, video_path)

# ------------------------------------------------------------------ record loop
frames, last_status = 0, 0.0
try:
    while not stop.is_set() and time.time() - t_start < duration:
        frame = cam.capture_array()
        if ROT is not None:
            frame = cv2.rotate(frame, ROT)
        latest["frame"], latest["seq"] = frame, latest["seq"] + 1
        view = draw(frame.copy(), result["dets"])
        el = time.time() - t_start
        cv2.putText(view, f"{datetime.now():%H:%M:%S}  {el:5.1f}s", (10, 28),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
        writer.write(view)
        frames += 1
        if el - last_status >= 10:
            last_status = el
            now_objs = Counter(d["label"] for d in result["dets"])
            log.info("[%6.1fs]  status: %d frames (%.1f fps), detect %.0f ms, seeing: %s", el, frames,
                     frames / el, result["ms"],
                     ", ".join(f"{n} x {l}" for l, n in now_objs.items()) or "nothing")
finally:
    stop.set()
    writer.release()
    cam.stop()
    cam.close()

el = time.time() - t_start
log.info("=" * 60)
log.info("DONE: %.0f s, %d frames (%.1f fps)", el, frames, frames / max(el, 1))
log.info("Video: %s (%.1f MB)", video_path, video_path.stat().st_size / 1e6)
log.info("Log:   %s", log_path)
if seen_total:
    log.info("Objects seen (first seen -> last seen):")
    for label, _ in seen_total.most_common():
        log.info("  %-14s %6.1fs -> %6.1fs", label, first_seen[label], last_seen[label])
else:
    log.info("No objects detected.")
