#!/usr/bin/env python3
"""Cabin Monitor: everyone in the cabin, what they are doing, live.

Combines (all pre-trained, all running on the Pi):
  YOLO11-pose + ByteTrack -> how many people, where, ID per person, movement, body posture
  YOLO11 objects           -> phone / laptop / cup / book near a person
  MediaPipe Face           -> looking at screen or away, eyes closed (drowsy), talking (mouth)
  MediaPipe Gesture        -> thumbs up, victory, open palm, pointing up, fist...
  MoViNet-A0 (stream)      -> activity name (typing, drinking, talking on phone...)

Run on the Pi:
    cd ~/RASPI2/cabin && venv/bin/python cabin_monitor.py
Open http://<pi-ip>:8001 . Logs in ~/RASPI2/cabin/logs/ . Ctrl+C to stop.
"""
import csv
import json
import logging
import math
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
from collections import Counter, deque
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np
import psutil
import yaml

import attributes as A
import fall_rules as FR
import table_monitor as TM

T0 = time.time()                       # start-up timing (STARTUP lines in the log)

BASE = Path(os.environ.get("CABIN_HOME") or Path(__file__).resolve().parent)   # CABIN_HOME = 2nd camera instance folder
CFG = yaml.safe_load((BASE / "cabin.yaml").read_text())
OVERRIDE = BASE / "settings_override.yaml"          # values changed from the dashboard (cabin.yaml untouched)
if OVERRIDE.exists():
    for sec, vals in (yaml.safe_load(OVERRIDE.read_text()) or {}).items():
        CFG.setdefault(sec, {}).update(vals)
CAM, MOD, FEAT, RULES = CFG["camera"], CFG["models"], CFG["features"], CFG["rules"]
SCH = CFG.setdefault("scheduler", {})
OBJ = CFG.setdefault("objects", {})
PPE = CFG.setdefault("ppe", {})
CLO = CFG.setdefault("clothing", {})
GEN = CFG.setdefault("gender", {})
TBL = CFG.setdefault("table_monitor", {})
LOG_DIR = BASE / CFG.get("log_dir", "logs")
LOG_DIR.mkdir(exist_ok=True)

logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s", datefmt="%H:%M:%S",
                    handlers=[logging.StreamHandler(sys.stdout),
                              logging.FileHandler(LOG_DIR / f"cabin_{datetime.now():%Y%m%d}.log")])
log = logging.getLogger("cabin")
for noisy in ("picamera2", "ultralytics", "werkzeug"):
    logging.getLogger(noisy).setLevel(logging.WARNING)

# COCO keypoints
NOSE, LEYE, REYE, LEAR, REAR, LSHO, RSHO, LELB, RELB, LWRI, RWRI, LHIP, RHIP, LKNE, RKNE, LANK, RANK = range(17)
SKELETON = [(LSHO, RSHO), (LSHO, LELB), (LELB, LWRI), (RSHO, RELB), (RELB, RWRI), (LSHO, LHIP), (RSHO, RHIP),
            (LHIP, RHIP), (LHIP, LKNE), (LKNE, LANK), (RHIP, RKNE), (RKNE, RANK)]
NEAR_OBJECTS = {"cell phone": "on phone", "laptop": "on laptop", "keyboard": "typing", "mouse": "using computer",
                "cup": "drinking", "bottle": "drinking", "wine glass": "drinking", "book": "reading",
                "sandwich": "eating", "pizza": "eating", "donut": "eating", "banana": "eating", "apple": "eating",
                "cake": "eating", "fork": "eating", "spoon": "eating", "remote": "using remote", "scissors": "using scissors",
                # kitchen (lunch time): heating a tiffin, washing a box, getting something from the fridge
                "microwave": "using microwave", "sink": "at sink", "refrigerator": "at fridge"}
# MoViNet labels that make sense in a cabin / office (others are ignored as noise)
CABIN_ACTIONS = {"typing", "using computer", "texting", "talking on cell phone", "writing", "reading book",
                 "reading newspaper", "drinking", "eating burger", "eating chips", "eating doughnuts", "yawning",
                 "stretching arm", "clapping", "laughing", "applauding", "shaking hands", "waving hand", "pointing",
                 "sneezing", "smoking", "massaging neck", "sweeping floor", "mopping floor", "counting money",
                 "dining", "answering questions", "looking at phone"}


# ------------------------------------------------------------------ optional modules
def try_load(name, fn):
    try:
        obj = fn()
        log.info("[ok]  %s loaded", name)
        return obj
    except Exception as e:
        log.warning("[--]  %s NOT available: %s", name, str(e).splitlines()[0][:120])
        return None


from ultralytics import YOLO  # noqa: E402  (required)
import torch  # noqa: E402

# Several camera slots share the Pi's 4 cores: 4 torch threads each makes them fight (each frame much slower).
TORCH_THREADS = int(SCH.get("torch_threads", 2 if os.environ.get("CABIN_HOME") else 4))
torch.set_num_threads(TORCH_THREADS)
cv2.setNumThreads(1)

pose_model = YOLO(str(BASE / MOD["pose"]), task="pose")
obj_model = try_load("YOLO objects", lambda: YOLO(str(BASE / MOD["objects"]), task="detect"))
log.info("[ok]  YOLO pose + ByteTrack loaded")


def load_mp_face():
    import mediapipe as mp
    from mediapipe.tasks.python import vision, BaseOptions
    return vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(BASE / MOD["face"])), num_faces=1,
        output_face_blendshapes=True, output_facial_transformation_matrixes=True)), mp


def load_mp_gesture():
    import mediapipe as mp
    from mediapipe.tasks.python import vision, BaseOptions
    return vision.GestureRecognizer.create_from_options(vision.GestureRecognizerOptions(
        base_options=BaseOptions(model_asset_path=str(BASE / MOD["gesture"])), num_hands=2)), mp


def load_movinet():
    try:
        from ai_edge_litert.interpreter import Interpreter
    except ImportError:
        from tflite_runtime.interpreter import Interpreter
    it = Interpreter(model_path=str(BASE / MOD["movinet"]), num_threads=2)
    runner = it.get_signature_runner()
    labels = [l.strip() for l in (BASE / MOD["movinet_labels"]).read_text().splitlines() if l.strip()]
    inputs = runner.get_input_details()
    init = {k: np.zeros(v["shape"], dtype=v["dtype"]) for k, v in inputs.items() if k != "image"}
    return runner, labels, init, inputs["image"]["shape"]


# Optional models load in the background after the camera and person tracking are running, so people show up
# on the dashboard ~30 s sooner; each feature switches on when its model is ready (all uses check for None).
face_mp = gest_mp = movinet = ppe_model = gender_model = seg_model = None


def load_optional():
    global face_mp, gest_mp, movinet, ppe_model, gender_model, seg_model, HM
    t = time.time()
    if FEAT.get("face"):
        face_mp = try_load("MediaPipe Face", load_mp_face)
    if FEAT.get("gesture"):
        gest_mp = try_load("MediaPipe Gesture", load_mp_gesture)
    if FEAT.get("movinet"):
        movinet = try_load("MoViNet activity", load_movinet)
    if FEAT.get("ppe") and MOD.get("ppe"):
        ppe_model = try_load("PPE (SH17 YOLOv8n)", lambda: YOLO(str(BASE / MOD["ppe"]), task="detect"))
    if FEAT.get("gender") and (MOD.get("gender") or MOD.get("gender_insight")):
        gender_model = try_load("Gender estimate (InsightFace genderage + GoogLeNet ensemble)", lambda: A.GenderNet(
            BASE / MOD["gender"] if MOD.get("gender") else None,
            BASE / MOD["gender_insight"] if MOD.get("gender_insight") else None))
    if FEAT.get("clothing") and MOD.get("clothing"):
        seg_model = try_load("Clothing (SegFormer-B0)", lambda: A.Segformer(BASE / MOD["clothing"]))
    if TBL.get("eating_check", True):
        try:
            from eating import HandMouth
            if (BASE / "models/face/face_detection_yunet_2023mar.onnx").exists():
                HM = HandMouth(BASE / MOD["gesture"], BASE / "models/face/face_detection_yunet_2023mar.onnx")
                log.info("[ok]  eating check (hands + face) loaded")
        except Exception as e:
            log.warning("[--]  eating check NOT available: %s", e)
    log.info("STARTUP optional models ready (%.0fs in background)", time.time() - t)


# ------------------------------------------------------------------ camera
class Camera(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.frame, self.seq, self.error = None, 0, None

    def run(self):
        rot = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}.get(
            int(CAM.get("rotate", 0)))
        while True:
            try:
                src = CAM["source"]
                gen = self._picam() if src == "picamera2" else self._rtsp() if src == "rtsp" else self._stream()
                for frame in gen:
                    if rot is not None:
                        frame = cv2.rotate(frame, rot)
                    self.frame, self.seq, self.error = frame, self.seq + 1, None
            except Exception as e:
                self.error = f"camera: {e}"
                log.error(self.error)
                time.sleep(3)

    def _picam(self):
        from picamera2 import Picamera2
        cam = Picamera2()
        cam.configure(cam.create_video_configuration(
            main={"size": (CAM["width"], CAM["height"]), "format": "RGB888"}, raw={"size": (1296, 972)}))
        cam.start()
        try:
            while True:
                yield cam.capture_array()
        finally:
            cam.stop(); cam.close()

    def _rtsp(self):
        """IP camera (e.g. Dahua) over RTSP. The password is kept in camera.secret (chmod 600), never in
        cabin.yaml: rtsp_url contains {password}, which is filled in here."""
        url = CAM["rtsp_url"]
        if "{password}" in url:
            sec = BASE / "camera.secret"
            if not sec.exists():
                raise RuntimeError("camera.secret missing (put the camera password in it)")
            url = url.replace("{password}", urllib.parse.quote(sec.read_text().strip(), safe=""))
        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")
        cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
        if not cap.isOpened():
            raise RuntimeError("cannot open RTSP stream (check IP / password / camera online)")
        try:
            while True:
                ok, f = cap.read()
                if not ok or f is None:
                    raise RuntimeError("RTSP stream ended")
                if f.shape[1] != CAM["width"] or f.shape[0] != CAM["height"]:
                    f = cv2.resize(f, (CAM["width"], CAM["height"]))
                yield f
        finally:
            cap.release()

    def _stream(self):
        resp, buf = urllib.request.urlopen(CAM["stream_url"], timeout=10), b""
        while True:
            chunk = resp.read(32768)
            if not chunk:
                raise RuntimeError("stream ended")
            buf += chunk
            a = buf.rfind(b"\xff\xd8")
            b = buf.find(b"\xff\xd9", a + 2) if a != -1 else -1
            if a != -1 and b != -1:                      # newest complete JPEG only
                jpg, buf = buf[a:b + 2], buf[b + 2:]
                f = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if f is not None:
                    yield cv2.resize(f, (CAM["width"], CAM["height"]))
            elif len(buf) > 3_000_000:
                buf = buf[-500_000:]


# ------------------------------------------------------------------ per-person state
class Person:
    def __init__(self, pid, now):
        self.id, self.first, self.last = pid, now, now
        self.box, self.kps, self.kconf = None, None, None
        self.trail = deque(maxlen=40)
        self.posture, self.moving, self.hand_raised = "?", False, False
        self.posture_hist = deque(maxlen=5)
        self.still_since = now                # when the person last stopped moving
        self.near = []                    # activities from nearby objects
        self.attention, self.drowsy, self.talking, self.eyes_closed_since = "?", False, False, None
        self.gesture = ""
        self.action, self.action_conf = "", 0.0
        self.mov_states = dict(movinet[2]) if movinet else None
        self.state_key = ""
        self.mouth_until, self.mouth_what = 0.0, ""   # hand-at-mouth activity, held a few seconds
        self.mouth_near, self.mouth_away_since = False, now
        self.mouth_hits = deque(maxlen=10)            # times the hand came UP to the mouth (bites / sips)
        self.phone_pose_since = None                  # head down + hands together in front (phone in hand)
        self.group_n, self.group_since = 0, None      # standing / talking together with others
        self.ppe = A.PPEState(PPE.get("vote_n", 5))
        self.clothing, self.clothing_at = {}, 0.0
        self.gender_votes, self.gender_at = deque(maxlen=GEN.get("votes", 9)), 0.0
        self.age_est = None
        self.face_box, self.face_at = None, 0.0        # precise face box from MediaPipe (frame coords)

    def ppe_list(self):
        return A.ppe_summary(self.ppe, PPE)

    def clothing_text(self):
        parts = []
        for k in ("upper", "lower"):
            c = self.clothing.get(k)
            if c:
                t = c["type"] + (f" ({c['sleeves']})" if c.get("sleeves") else "")
                parts.append(f"{A.describe_colours(c['colours'])} {t}")
        return ", ".join(parts)

    MAIN = [  # (keyword in near/action, friendly text) - first match wins
        ("talking on phone", "On a phone call"), ("talking on cell phone", "On a phone call"),
        ("on phone", "Looking at phone"), ("texting", "Looking at phone"), ("looking at phone", "Looking at phone"),
        ("typing", "Typing"), ("on laptop", "Working on laptop"), ("using computer", "Working on computer"),
        ("eating", "Eating"), ("dining", "Eating"), ("drinking", "Drinking"),
        ("using microwave", "Using microwave"), ("at sink", "At the sink"), ("at fridge", "At the fridge"),
        ("reading", "Reading"), ("writing", "Writing"), ("yawning", "Yawning"), ("stretching", "Stretching"),
        ("laughing", "Laughing"), ("clapping", "Clapping"), ("applauding", "Clapping"),
        ("waving", "Waving"), ("pointing", "Pointing"), ("shaking hands", "Shaking hands"),
        ("sweeping", "Cleaning"), ("mopping", "Cleaning"), ("smoking", "Smoking"),
    ]

    def doing(self):
        """One friendly line: '<Posture> · <main activity>'."""
        pose = {"sitting": "Sitting", "standing": "Standing", "bending": "Bending", "lying": "Lying down"}.get(
            self.posture, "Present")
        if self.moving and self.posture == "standing":
            pose = "Walking"
        if time.time() < self.mouth_until:              # hand at mouth beats everything else
            return f"{pose} · {self.mouth_what}"
        desk_only = ("on laptop", "typing", "using computer", "reading", "writing")
        near = [n for n in self.near if not (pose in ("Walking", "Standing") and n in desk_only)]
        clues = " | ".join(near + [self.action])
        act = next((txt for key, txt in self.MAIN if key in clues), "")
        now = time.time()
        if not act and self.phone_pose_since and now - self.phone_pose_since >= 3:
            act = "Looking at phone (likely)"
        if not act and self.group_since and now - self.group_since >= 6 and self.group_n >= 2:
            act = f"In a group conversation ({self.group_n} people)"
        if not act:
            if self.drowsy:
                act = "Eyes closed (drowsy)"
            elif self.hand_raised:
                act = "Hand raised"
            elif self.talking:
                act = "Talking"
            elif self.attention == "looking ahead" and self.posture == "sitting":
                act = "At desk"
        return f"{pose} · {act}" if act else pose

    def summary(self):
        parts = [self.posture]
        if self.moving:
            parts.append("walking" if self.posture == "standing" else "moving")
        if self.hand_raised:
            parts.append("hand raised")
        parts += self.near
        if self.action:
            parts.append(f"{self.action} ({int(self.action_conf * 100)}%)")
        if self.attention not in ("?", ""):
            parts.append(self.attention)
        if self.drowsy:
            parts.append("DROWSY")
        if self.talking:
            parts.append("talking")
        if self.gesture:
            parts.append(f"gesture: {self.gesture}")
        return ", ".join(dict.fromkeys(p for p in parts if p))


people: dict[int, Person] = {}
latest_raw = None          # newest camera frame (no drawings) for per-person photos
latest_raw_jpeg = None     # same frame as JPEG (zone editor on the dashboard)


def table_event(ev):
    """Table state change -> log + CSV (one row per change, not per frame)."""
    log.info("TABLE %s: %s -> %s %s", ev["table_id"], ev["from"], ev["to"], ", ".join(ev["notes"]))
    f = LOG_DIR / f"table_events_{datetime.now():%Y%m%d}.csv"
    new = not f.exists()
    with f.open("a", newline="") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["time", "table_id", "from", "to", "prev_duration_s", "food_items", "objects",
                        "person_count", "visibility", "notes"])
        w.writerow([ev["time"], ev["table_id"], ev["from"], ev["to"], ev["prev_duration_s"],
                    "|".join(ev["food_items"]), "|".join(ev["objects"]), ev["person_count"], ev["visibility"],
                    "|".join(ev["notes"])])
    table_events.appendleft(ev)


table_events = deque(maxlen=100)
TBL.setdefault("rules", {})["store_dir"] = str(BASE / "table_refs")
TMON = TM.TableMonitor(TBL, table_event) if TBL.get("enabled") else None

# safety notifications (fall, unknown person, smoking, fire): alerts.py, settings in cabin.yaml "alerts:"
import alerts as AL  # noqa: E402
try:
    ALERTS = AL.Alerts(CFG.get("alerts"), BASE, str(CFG.get("camera_name") or "camera"), BASE, log)
except Exception as e:                                 # never let notifications stop the camera AI
    log.warning("[--]  notifications NOT available: %s", e)
    ALERTS = None
table_cache = {"t": 0.0, "dets": []}   # last table-crop detections (reused between scans)
yoloe_cache = {"t": 0.0, "dets": [], "model": None, "tried": False}   # open-vocabulary food/plate detector
YOLOE_RENAME = {"phone": "cell phone", "paper plate": "plate",
                # lunch words (models/yoloe/yoloe-11s-lunch.pt) -> names table_monitor knows
                "steel lunch box": "tiffin box", "steel plate": "plate", "glass": "cup", "water bottle": "bottle",
                # kitchen words (models/yoloe/yoloe-11s-kitchen*): 'microwave' is what NEAR_OBJECTS / reports know
                "microwave oven": "microwave", "plastic chair": "chair", "electric kettle": "kettle"}


def extra_objects(frame, det):
    """Kitchen camera: what the YOLOE kitchen words found in the whole picture (stool, bucket, ladder, microwave,
    plates, tiffins...; table_monitor.yoloe_full_frame) + fixed appliances drawn in the config (objects.landmarks:
    [{label, box: [x1, y1, x2, y2] 0-1}]) - a fridge / microwave stays known while someone stands in front of it,
    which is exactly when it is used. Returned in the objects_detail format, marked with 'src'."""
    h, w = frame.shape[:2]
    out = []
    fresh = time.time() - yoloe_cache["t"] <= float(TBL.get("yoloe_every_s", 6.0)) * 3
    if TBL.get("yoloe_full_frame") and fresh:
        for d in yoloe_cache["dets"]:
            allow = OBJ.get("yoloe_labels")            # only words this camera's test showed are reliable
            if d["label"] == "person" or d["conf"] < float(OBJ.get("yoloe_conf", 0.3)) or (allow and d["label"] not in allow):
                continue
            b = np.asarray(d["box"], np.float32)
            if any(e["label"] == d["label"] and iou(e["box"], b) > 0.5 for e in det + out):
                continue
            out.append({"label": d["label"], "conf": round(float(d["conf"]), 2), "box": b, "id": None,
                        "zone": zone_of(b), "src": "yoloe"})
    for lm in OBJ.get("landmarks") or []:
        x1, y1, x2, y2 = lm["box"]
        b = np.array([x1 * w, y1 * h, x2 * w, y2 * h], np.float32)
        out = [e for e in out if not (e["label"] == lm["label"] and iou(e["box"], b) > 0.3)]   # the fixed box wins
        if not any(e["label"] == lm["label"] and iou(e["box"], b) > 0.3 for e in det):
            out.append({"label": lm["label"], "conf": 1.0, "box": b, "id": None, "zone": zone_of(b), "src": "fixed"})
    return out


def yoloe_model():
    """YOLOE with the snack words built in (models/yoloe/yoloe-11s-table.pt, no 600 MB text encoder needed)."""
    if not yoloe_cache["tried"]:
        yoloe_cache["tried"] = True
        path = BASE / TBL.get("yoloe_model", "models/yoloe/yoloe-11s-table.pt")
        tuned = BASE / TBL.get("table_model", "models/table/table_items_v1.pt")
        if TBL.get("yoloe", True) and tuned.exists():         # our fine-tuned table-items model (faster, better)
            path = tuned
        if TBL.get("yoloe", True) and path.exists():
            try:
                from ultralytics import YOLO, YOLOE
                if path.is_dir():                              # OpenVINO export (words already built in, ~6x faster)
                    yoloe_cache["model"] = YOLO(str(path), task="segment" if "seg" in path.name or "yoloe" in path.name else "detect")
                else:
                    yoloe_cache["model"] = YOLOE(str(path)) if "yoloe" in path.name else YOLO(str(path))
                log.info("[ok]  YOLOE table detector loaded (%s)", ", ".join(list(yoloe_cache["model"].names.values())[:8]))
            except Exception as e:
                log.warning("[--]  YOLOE NOT available: %s", e)
    return yoloe_cache["model"]
HM = None                              # hand-at-mouth check (MediaPipe hands + YuNet face) for eating
hm_last = {}                           # person id -> (last check time, hand at mouth until); HM loads in load_optional()
IDM = None                             # identity manager (same person returning = same Person number)
IDM_TRIED = False


def load_identity():
    """Started on first use, so a table zone drawn later on the dashboard also gets identities."""
    global IDM, IDM_TRIED
    if IDM_TRIED:
        return IDM
    IDM_TRIED = True
    if not CFG.get("identity", {}).get("enabled", TBL.get("identify", True)) or \
            not (BASE / "models/reid/person_reid_youtu_2021nov.onnx").exists():
        log.info("[--]  identity off (disabled or re-ID model missing)")
        return None
    try:
        from identity import IdentityManager
        # cameras on one room ("Development", "Development (view 2)") share one list of people, so each
        # person has one number in the room; on the PC the slots sit side by side, so the list lives next to them
        room = re.sub(r"\s*\(view \d+\)\s*$", "", str(CFG.get("camera_name") or "room")).strip() or "room"
        shared = Path(os.environ.get("ID_SHARED_DIR") or (BASE.parent / "_identity" if os.environ.get("CABIN_HOME")
                                                         else BASE / "identity_data")) / re.sub(r"[^\w-]+", "_", room)
        # desks seen by several cameras of the room (pcedge/view_pairs.yaml): links one person across views
        seats = None
        for f in (BASE / "view_pairs.yaml", BASE.parent.parent / "view_pairs.yaml"):
            if f.exists():
                try:
                    y = yaml.safe_load(f.read_text(encoding="utf-8")) or {}
                    if str(y.get("room", room)) == room and any(BASE.name in d for d in y.get("seats", [])):
                        seats = y
                        break
                except Exception as e:
                    log.warning("view_pairs.yaml not read: %s", e)
        IDM = IdentityManager(BASE, BASE / "identity_data", match=float(TBL.get("id_match", 0.70)), log=log,
                              shared_dir=shared, cam=BASE.name, roster_max=int(TBL.get("id_roster_max", 15)), seats=seats,
                              spot_match=float(TBL["id_spot_match"]) if TBL.get("id_spot_match") is not None else None)
        log.info("[ok]  identity list shared by room '%s' (%s)%s", room, shared,
                 f", {len(seats['seats'])} desks linked across cameras" if seats else "")
        log.info("[ok]  identity (re-ID body+clothes%s, gender check) loaded", ", face" if IDM.face else "")
    except Exception as e:
        log.warning("[--]  identity NOT available: %s", e)
    return IDM
stats = {"peak": 0, "unique": set(), "date": datetime.now().strftime("%Y-%m-%d")}
lock = threading.Lock()
latest_jpeg, fps_now, objects_now = None, 0.0, []
objects_detail = []        # [{label, conf, box, id, zone}] from the last object pass
obj_stats = {"seen": {}, "unique": {}, "date": stats["date"]}   # (label,id) -> hits ; label -> set(ids)
timings = {}               # model -> smoothed inference ms

# ------------------------------------------------------------------ occupancy heatmap
# Accumulates where people stand/sit over the day (foot point of each confirmed person),
# in normalised grid cells, so it is independent of the camera resolution. Rendered on demand.
HEAT_W, HEAT_H = 160, 128
HEAT = {"grid": np.zeros((HEAT_H, HEAT_W), np.float32), "date": stats["date"], "ref": None, "saved": 0.0}
HEAT_DIR = BASE / "heatmap_data"


def heat_add(cx, cy, fw, fh):
    """Add one person foot point (pixel cx,cy in a frame fw x fh) with a small 3x3 splat."""
    if fw <= 0 or fh <= 0:
        return
    gx = int(cx / fw * HEAT_W); gy = int(cy / fh * HEAT_H)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            x, y = gx + dx, gy + dy
            if 0 <= x < HEAT_W and 0 <= y < HEAT_H:
                HEAT["grid"][y, x] += 1.0 if (dx == 0 and dy == 0) else 0.4


def heat_roll():
    today = datetime.now().strftime("%Y-%m-%d")
    if today != HEAT["date"]:
        HEAT["grid"][:] = 0; HEAT["date"] = today


def heat_save():
    try:
        HEAT_DIR.mkdir(parents=True, exist_ok=True)
        np.save(HEAT_DIR / f"heat_{HEAT['date']}.npy", HEAT["grid"])
        for old in sorted(HEAT_DIR.glob("heat_*.npy"))[:-7]:
            old.unlink()
    except Exception as e:
        log.warning("heatmap save failed: %s", e)


def heat_load():
    f = HEAT_DIR / f"heat_{HEAT['date']}.npy"
    if f.exists():
        try:
            g = np.load(f)
            if g.shape == (HEAT_H, HEAT_W):
                HEAT["grid"] = g.astype(np.float32)
        except Exception:
            pass


def heat_render(base_frame):
    """Colour heatmap overlaid on a dimmed copy of base_frame. Returns a BGR image."""
    if base_frame is None:
        return None
    h, w = base_frame.shape[:2]
    g = HEAT["grid"]
    if g.max() <= 0:
        canvas = (base_frame * 0.55).astype(np.uint8)
        cv2.putText(canvas, "No occupancy data yet", (20, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (240, 240, 240), 2)
        return canvas
    norm = np.power(g / g.max(), 0.6)                         # gamma so busy spots do not wash out the rest
    big = cv2.resize(norm, (w, h), interpolation=cv2.INTER_CUBIC)
    big = cv2.GaussianBlur(big, (0, 0), sigmaX=w / 90)
    cmap = cv2.applyColorMap((np.clip(big, 0, 1) * 255).astype(np.uint8), cv2.COLORMAP_TURBO)
    alpha = np.clip(big * 1.3, 0, 0.85)[:, :, None]
    base = (base_frame.astype(np.float32) * 0.5)             # dim the scene so colours read
    out = base * (1 - alpha) + cmap.astype(np.float32) * alpha
    return out.astype(np.uint8)



def timing(name, ms):
    if ms:
        timings[name] = round(ms if name not in timings else timings[name] * 0.7 + ms * 0.3, 1)


def zone_of(box):
    """Name of the configured zone containing the object's bottom-centre point ('' if none)."""
    zs = OBJ.get("zones") or {}
    if not zs or latest_raw is None:
        return ""
    h, w = latest_raw.shape[:2]
    pt = (float((box[0] + box[2]) / 2), float(box[3] - (box[3] - box[1]) * 0.1))
    for name, poly in zs.items():
        if cv2.pointPolygonTest(np.array([[x * w, y * h] for x, y in poly], np.float32), pt, False) >= 0:
            return name
    return ""


def event_log(kind, p, detail=""):
    f = LOG_DIR / f"events_{datetime.now():%Y%m%d}.csv"
    new = not f.exists()
    with f.open("a", newline="") as fh:
        w = csv.writer(fh)
        if new:
            w.writerow(["time", "event", "person_id", "detail"])
        w.writerow([datetime.now().strftime("%H:%M:%S"), kind, p.id, detail])


# ------------------------------------------------------------------ analysis helpers
def kp(p, i, min_conf=0.4):
    return p.kps[i] if p.kconf[i] >= min_conf else None


def angle(a, b, c):
    ba, bc = a - b, c - b
    cosv = np.dot(ba, bc) / (np.linalg.norm(ba) * np.linalg.norm(bc) + 1e-6)
    return math.degrees(math.acos(np.clip(cosv, -1, 1)))


def on_chair(p, objs):
    """A chair overlapping the lower half of the person -> they are sitting on it."""
    x1, y1, x2, y2 = p.box
    if (y2 - y1) > (x2 - x1) * 2.0:          # tall and narrow = standing in front of a chair
        return False
    mid = y1 + (y2 - y1) * 0.5
    for label, (cx1, cy1, cx2, cy2) in objs:
        if label in ("chair", "couch"):
            ox = min(x2, cx2) - max(x1, cx1)
            oy = min(y2, cy2) - max(mid, cy1)
            if ox > (x2 - x1) * 0.3 and oy > (y2 - mid) * 0.3:
                return True
    return False


def bending(p):
    sh = [kp(p, LSHO), kp(p, RSHO)]
    hp = [kp(p, LHIP), kp(p, RHIP)]
    if any(v is None for v in sh + hp):
        return False
    t = np.mean(sh, 0) - np.mean(hp, 0)
    lean = math.degrees(math.atan2(abs(t[0]), abs(t[1]) + 1e-6))   # 0 = upright, 90 = flat
    return 30 <= lean <= 70


def posture(p, objs=(), frame_wh=None):
    x1, y1, x2, y2 = p.box
    w, h = x2 - x1, y2 - y1
    sh = [kp(p, LSHO), kp(p, RSHO)]
    hp = [kp(p, LHIP), kp(p, RHIP)]
    kn = [kp(p, LKNE), kp(p, RKNE)]
    an = [kp(p, LANK), kp(p, RANK)]
    # lying only if the TORSO is horizontal (or the whole flat body is visible), and never for a person cut off
    # by the frame edge: their hip points are guesses (see fall_rules.py)
    lie = FR.lying(p.box, p.kps, p.kconf, frame_wh)
    if lie:
        return "lying"
    if lie is None:
        return "upper"
    # facing the camera while seated, the thighs point at the lens and look short (test video: median 0.55
    # of torso length; standing people 0.63-0.71) - knee angle / thigh direction are fooled by this view
    ratios = [np.linalg.norm(kn[i] - hp[i]) / max(1.0, float(np.linalg.norm(hp[i] - sh[i])))
              for i in range(2) if hp[i] is not None and kn[i] is not None and sh[i] is not None]
    if ratios and np.median(ratios) < RULES.get("sit_thigh_ratio", 0.6):
        return "sitting"
    knee_angles = [angle(hp[i], kn[i], an[i]) for i in range(2)
                   if hp[i] is not None and kn[i] is not None and an[i] is not None]
    if knee_angles:
        if max(knee_angles) <= 155:
            return "sitting"
        return "bending" if bending(p) else "standing"
    if on_chair(p, objs):
        return "sitting"
    if bending(p):
        return "bending"
    for i in range(2):                              # knees visible but ankles hidden (desk)
        if hp[i] is not None and kn[i] is not None:
            thigh = kn[i] - hp[i]
            return "sitting" if abs(thigh[0]) > abs(thigh[1]) * 0.8 else "standing"
    return "upper"          # only head/shoulders visible (desk, monitor or chair in front): decided in the loop


def near_objects(p, objs):
    x1, y1, x2, y2 = p.box
    pw, ph = x2 - x1, y2 - y1
    hands = [k for k in (kp(p, LWRI, .3), kp(p, RWRI, .3)) if k is not None]
    head = kp(p, NOSE, .3)
    found = []
    for label, (ox1, oy1, ox2, oy2) in objs:
        if label not in NEAR_OBJECTS:
            continue
        oc = np.array([(ox1 + ox2) / 2, (oy1 + oy2) / 2])
        touch = any(np.linalg.norm(oc - hnd) < max(ox2 - ox1, oy2 - oy1) * 0.9 + pw * 0.15 for hnd in hands)
        at_head = head is not None and np.linalg.norm(oc - head) < ph * 0.3
        in_front = ox1 < x2 + pw * 0.3 and ox2 > x1 - pw * 0.3 and oy1 < y2 and oy2 > y1 + ph * 0.25
        act = NEAR_OBJECTS[label]
        if label == "cell phone" and at_head:
            found.append("talking on phone")
        elif label in ("cup", "bottle", "wine glass"):
            if at_head:
                found.append("drinking")
        elif touch or (in_front and label in ("laptop", "keyboard", "book")):
            found.append(act)
    return list(dict.fromkeys(found))


FOOD = {"sandwich", "pizza", "donut", "banana", "apple", "cake", "fork", "spoon", "bowl", "hot dog", "orange", "carrot"}


def hand_at_mouth(p, objs, now):
    """Hand at the mouth -> eating / drinking / phone call, but ONLY with evidence:
    food, a cup or a phone at the mouth or in that hand, or repeated hand-to-mouth movements (bites, >= 3 in a
    minute). A hand simply resting on the chin or face (thinking, leaning on the desk) is NOT eating."""
    nose = kp(p, NOSE, .3)
    ls, rs = kp(p, LSHO, .3), kp(p, RSHO, .3)
    if nose is None:
        return
    scale = np.linalg.norm(ls - rs) if ls is not None and rs is not None else (p.box[2] - p.box[0]) * 0.5
    mouth = nose + np.array([0, scale * 0.15])
    near_mouth = [w for w in (kp(p, LWRI, .25), kp(p, RWRI, .25)) if w is not None
                  and np.linalg.norm(w - mouth) < scale * 0.55]
    if not near_mouth:
        if p.mouth_near:
            p.mouth_away_since = now
        p.mouth_near = False
        return
    if not p.mouth_near and now - p.mouth_away_since >= 1.0:     # the hand came up again after >= 1 s away
        p.mouth_hits.append(now)
    p.mouth_near = True
    while p.mouth_hits and now - p.mouth_hits[0] > 60:
        p.mouth_hits.popleft()
    what = None
    for label, (ox1, oy1, ox2, oy2) in objs:
        oc = np.array([(ox1 + ox2) / 2, (oy1 + oy2) / 2])
        if not (np.linalg.norm(oc - mouth) < scale * 0.9 or any(np.linalg.norm(oc - w) < scale * 0.6 for w in near_mouth)):
            continue
        if label in ("cup", "bottle", "wine glass"):
            what = "Drinking"
            break
        if label == "cell phone":
            what = "On a phone call"
            break
        if label in FOOD:
            what = "Eating"
    if what is None and len(p.mouth_hits) >= 3:
        what = "Eating (likely)"                                  # repeated bites, food not visible
    if what:
        p.mouth_what, p.mouth_until = what, now + RULES.get("hold_seconds", 5)


def phone_pose(p, now):
    """Head down, both hands together in front of the chest, no laptop/keyboard: most likely looking at a phone.
    (Phones are small and often hidden in the hands, so the object model misses many of them.)"""
    ls, rs, nose = kp(p, LSHO, .4), kp(p, RSHO, .4), kp(p, NOSE, .4)
    lw, rw = kp(p, LWRI, .35), kp(p, RWRI, .35)
    ok = False
    if ls is not None and rs is not None and nose is not None and lw is not None and rw is not None:
        sw = max(np.linalg.norm(ls - rs), 1.0)
        sh_y = (ls[1] + rs[1]) / 2
        hips = [h for h in (kp(p, LHIP, .3), kp(p, RHIP, .3)) if h is not None]
        hip_y = float(np.mean([h[1] for h in hips])) if hips else sh_y + 2.2 * sw
        hy, hx = (lw[1] + rw[1]) / 2, (lw[0] + rw[0]) / 2
        desk = any(n in p.near for n in ("on laptop", "typing", "using computer"))
        ok = (np.linalg.norm(lw - rw) < 0.7 * sw                       # hands together
              and sh_y + 0.2 * sw < hy < hip_y + 0.3 * sw                # between chest and lap
              and abs(hx - (ls[0] + rs[0]) / 2) < 0.8 * sw               # in front of the body
              and nose[1] > sh_y - 0.45 * sw                             # head bent down
              and not desk)
    p.phone_pose_since = (p.phone_pose_since or now) if ok else None


def update_groups(pids, now):
    """People standing (or sitting away from a laptop) close together -> in a group conversation.
    Desk workers sitting side by side at their laptops are not a group."""
    ps = [people[i] for i in pids if i in people and people[i].box is not None]
    free = [p for p in ps if p.posture == "standing" or not any(n in p.near for n in ("on laptop", "typing", "using computer"))]
    for a in free:
        n = 1
        ax, aw, ah, ab = (a.box[0] + a.box[2]) / 2, a.box[2] - a.box[0], a.box[3] - a.box[1], a.box[3]
        for b in free:
            if b is a:
                continue
            bx, bw, bh, bb = (b.box[0] + b.box[2]) / 2, b.box[2] - b.box[0], b.box[3] - b.box[1], b.box[3]
            if min(ah, bh) < 0.6 * max(ah, bh):                       # very different size = different depth
                continue
            if abs(ax - bx) < 1.6 * (aw + bw) / 2 and abs(ab - bb) < 0.35 * max(ah, bh):
                n += 1
        a.group_n = n
        a.group_since = (a.group_since or now) if n >= 2 else None
    for p in ps:
        if p not in free:
            p.group_n, p.group_since = 0, None


def crop(frame, box, pad=0.15):
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = box
    px, py = (x2 - x1) * pad, (y2 - y1) * pad
    x1, y1 = int(max(0, x1 - px)), int(max(0, y1 - py))
    x2, y2 = int(min(w, x2 + px)), int(min(h, y2 + py))
    return frame[y1:y2, x1:x2] if x2 - x1 > 20 and y2 - y1 > 20 else None


def run_face(p, frame, now):
    face_lm, mp = face_mp
    c = crop(frame, (p.box[0], p.box[1], p.box[2], p.box[1] + (p.box[3] - p.box[1]) * 0.45), 0.1)
    if c is None:
        return
    res = face_lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(c, cv2.COLOR_BGR2RGB)))
    if not res.face_landmarks:
        p.attention = "face not visible"
        return
    H, W = frame.shape[:2]
    bx1, by1, bx2, by2 = p.box[0], p.box[1], p.box[2], p.box[1] + (p.box[3] - p.box[1]) * 0.45
    ox, oy = max(0, bx1 - (bx2 - bx1) * 0.1), max(0, by1 - (by2 - by1) * 0.1)        # same as crop()
    pts = np.array([(l.x * c.shape[1] + ox, l.y * c.shape[0] + oy) for l in res.face_landmarks[0]])
    p.face_box, p.face_at = (*pts.min(0), *pts.max(0)), now
    bs = {b.category_name: b.score for b in res.face_blendshapes[0]}
    closed = (bs.get("eyeBlinkLeft", 0) + bs.get("eyeBlinkRight", 0)) / 2 > 0.55
    if closed:
        p.eyes_closed_since = p.eyes_closed_since or now
        p.drowsy = now - p.eyes_closed_since >= RULES["drowsy_seconds"]
    else:
        p.eyes_closed_since, p.drowsy = None, False
    p.talking = bs.get("jawOpen", 0) > 0.25
    m = np.array(res.facial_transformation_matrixes[0])
    yaw = math.degrees(math.atan2(m[0, 2], m[2, 2]))
    pitch = math.degrees(math.asin(-np.clip(m[1, 2], -1, 1)))
    p.attention = "looking down" if pitch < -20 else "looking away" if abs(yaw) > 30 else "looking ahead"


def run_gesture(p, frame):
    rec, mp = gest_mp
    c = crop(frame, p.box, 0.1)
    if c is None:
        return
    res = rec.recognize(mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(c, cv2.COLOR_BGR2RGB)))
    names = [g[0].category_name for g in res.gestures if g and g[0].score > 0.6 and g[0].category_name != "None"]
    p.gesture = ", ".join(n.replace("_", " ").lower() for n in names)


def run_movinet(p, frame):
    runner, labels, init, shape = movinet
    if p.mov_states is None:                        # person seen before MoViNet finished loading
        p.mov_states = dict(init)
    c = crop(frame, p.box, 0.1)
    if c is None:
        return
    size = int(shape[-2])
    img = cv2.resize(cv2.cvtColor(c, cv2.COLOR_BGR2RGB), (size, size)).astype(np.float32) / 255.0
    out = runner(**p.mov_states, image=img[None, None])
    logits = out.pop("logits")[0]
    p.mov_states = out
    prob = np.exp(logits - logits.max()); prob /= prob.sum()
    for i in np.argsort(prob)[::-1][:5]:            # best label that makes sense in a cabin
        if labels[i] in CABIN_ACTIONS and prob[i] > 0.40:
            p.action, p.action_conf = labels[i], float(prob[i])
            return
    p.action, p.action_conf = "", 0.0


alias = {}                 # tracker id -> person id after re-identification


def iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter + 1e-6)


def reidentify(box, now):
    """A new track ID close to where a confirmed person was recently lost is that same person.
    At ~1.5 fps ByteTrack often loses people behind chairs/monitors and gives a new ID."""
    best, best_score = None, 0.0
    for q in people.values():
        gap = now - q.last
        if q.box is None or gap <= 0 or gap > RULES.get("reid_seconds", 20) or q.hits < SCH.get("confirm_frames", 3):
            continue
        w = max(1.0, q.box[2] - q.box[0])
        dist = math.hypot((box[0] + box[2] - q.box[0] - q.box[2]) / 2, (box[1] + box[3] - q.box[1] - q.box[3]) / 2) / w
        score = iou(box, q.box) + max(0.0, 1 - dist) * 0.5
        if (iou(box, q.box) >= 0.3 or dist < 0.5) and score > best_score:
            best, best_score = q, score
    return best


def run_ppe(p, frame):
    return A.run_ppe(ppe_model, frame, p.box, p.ppe, PPE)


def run_gender(p, frame):
    p.gender_at = time.time()
    fb = p.face_box if time.time() - p.face_at < 3 else p.ppe.face
    r = gender_model(frame, fb)
    if r:
        p.gender_votes.append(r[:2])
        p.age_est = r[3]
        return r[2]
    return 0.0


def run_cloth(p, frame):
    res, ms = A.run_clothing(seg_model, frame, p.box, CLO)
    p.clothing_at = time.time()
    legs = any(kp(p, h, .5) is not None and kp(p, k, .5) is not None for h, k in ((LHIP, LKNE), (RHIP, RKNE)))
    if res and not legs:                            # legs hidden (desk / chair): a "lower garment" would be a guess
        res.pop("lower", None)
    if res:                                         # keep the last good result if this view was poor
        p.clothing = res
    return ms


# ------------------------------------------------------------------ drawing
COLORS = [(255, 128, 0), (0, 200, 255), (200, 0, 255), (0, 220, 120), (255, 60, 60), (60, 60, 255), (220, 220, 0)]


OBJ_COLORS = {}


def obj_color(label):
    if label not in OBJ_COLORS:
        h = (sum(map(ord, label)) * 37) % 180
        OBJ_COLORS[label] = tuple(int(v) for v in cv2.cvtColor(np.uint8([[[h, 160, 230]]]), cv2.COLOR_HSV2BGR)[0, 0])
    return OBJ_COLORS[label]


def put_label(frame, text, x, y, bg, fg=(0, 0, 0), scale=0.45):
    (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
    x, y = max(0, int(x)), max(th + 4, int(y))
    cv2.rectangle(frame, (x, y - th - 4), (x + tw + 6, y + 3), bg, -1)
    cv2.putText(frame, text, (x + 3, y), cv2.FONT_HERSHEY_SIMPLEX, scale, fg, 1, cv2.LINE_AA)


def seen_window(base):
    """How long ago a person may have been seen and still count as in view. At least `base` seconds, but
    ~2.5 frames at the current frame rate: with several AI cameras a slot can drop to 0.2 fps (a frame every
    5 s), and a fixed 1 s window then showed IN CABIN 0 and no person boxes at all."""
    return max(base, min(30.0, 2.5 / max(fps_now, 0.05)))


def draw(frame, objs):
    h, w = frame.shape[:2]
    for name, poly in (OBJ.get("zones") or {}).items():               # zones
        pts = np.array([[x * w, y * h] for x, y in poly], np.int32)
        cv2.polylines(frame, [pts], True, (0, 255, 255), 1)
        put_label(frame, f"zone: {name}", pts[:, 0].min(), pts[:, 1].min() + 14, (0, 200, 200))
    if inventory_fresh():                                              # room inventory (full-resolution scan)
        for d in INV["boxes"]:
            x1, y1, x2, y2 = map(int, d["box"])
            cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 200, 255), 1)
            put_label(frame, f"{d['label']} {d['conf']:.2f}", x1, y1 - 2, (0, 200, 255), scale=0.38)
    for d in objects_detail:                                           # objects: box + label + conf + track id
        x1, y1, x2, y2 = map(int, d["box"])
        col = obj_color(d["label"])
        cv2.rectangle(frame, (x1, y1), (x2, y2), col, 1)
        put_label(frame, f"{d['label']} {d['conf']:.2f}" + (f" #{d['id']}" if d["id"] is not None else ""),
                  x1, y1 - 2, col, scale=0.4)
    for p in people.values():
        if p.box is None or time.time() - p.last > seen_window(1.0):
            continue
        col = COLORS[p.id % len(COLORS)]
        x1, y1, x2, y2 = map(int, p.box)
        cv2.rectangle(frame, (x1, y1), (x2, y2), col, 2)
        for a, b in SKELETON:
            if p.kconf[a] > .4 and p.kconf[b] > .4:
                cv2.line(frame, tuple(map(int, p.kps[a])), tuple(map(int, p.kps[b])), col, 2)
        pts = [tuple(map(int, t)) for t in p.trail]
        for i in range(1, len(pts)):
            cv2.line(frame, pts[i - 1], pts[i], col, 1)
        for lab, conf, (bx1, by1, bx2, by2) in p.ppe.boxes if time.time() - p.ppe.at < 6 else []:
            cv2.rectangle(frame, (int(bx1), int(by1)), (int(bx2), int(by2)), (0, 255, 0), 2)
            put_label(frame, f"{lab} {conf:.2f}", bx1, by1 - 2, (0, 255, 0), scale=0.4)
        mins = int((time.time() - p.first) // 60)
        ppe = [f"{x['item']} {x['conf']:.2f}" if x["state"] == "seen" else f"{x['item']}: {x['state']}"
               for x in p.ppe_list()]
        lines = [f"#{p.id} {p.doing()}", f"{mins} min" + (f" | {p.gesture}" if p.gesture else "")
                 + ("  DROWSY" if p.drowsy else "")]
        if ppe:
            lines.append("PPE: " + ", ".join(ppe))
        if p.clothing:
            lines.append(p.clothing_text())
        for i, t in enumerate(lines[:5]):
            put_label(frame, t, x1, y1 + 18 + i * 18, col, scale=0.5)
    if TMON is not None:
        TM.draw_tables(frame, TMON)
    n = sum(1 for p in people.values() if time.time() - p.last < seen_window(1.0) and p.hits >= SCH.get("confirm_frames", 3))
    cv2.rectangle(frame, (0, 0), (w, 30), (0, 0, 0), -1)
    cv2.putText(frame, f"{datetime.now():%H:%M:%S}   IN CABIN: {n}   peak {stats['peak']}   "
                f"visitors today {len(stats['unique'])}   {fps_now:.1f} fps", (8, 21),
                cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1, cv2.LINE_AA)
    cnt = object_counts(objects_detail)                                # object counts bar (bottom)
    if cnt:
        txt = "OBJECTS: " + "  ".join(f"{k} {v}" for k, v in cnt.most_common())
        cv2.rectangle(frame, (0, h - 28), (w, h), (0, 0, 0), -1)
        cv2.putText(frame, txt[:110], (8, h - 9), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120, 255, 255), 1, cv2.LINE_AA)
    return frame


# ------------------------------------------------------------------ model manager
def cpu_temp():
    try:
        return int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000
    except Exception:
        return 0.0


class ModelManager:
    """Decides which model runs when, based on people present, what they are doing and Pi temperature."""

    def __init__(self):
        self.mode, self.temp, self.heat = "IDLE", 0.0, "ok"
        self.last_seen_person = 0.0
        self.last_temp_read = 0.0
        self.turn = 0
        self.plan = {}

    def update(self, n_people, now):
        if now - self.last_temp_read > 5:
            self.temp, self.last_temp_read = cpu_temp(), now
            heat = "hot" if self.temp >= SCH.get("temp_hot", 83) else \
                   "warm" if self.temp >= SCH.get("temp_warm", 78) else "ok"
            if heat != self.heat:
                log.info("TEMP %.1f C -> %s (%s)", self.temp, heat.upper(),
                         {"ok": "all models normal", "warm": "heavy models every 2nd turn",
                          "hot": "heavy models paused"}[heat])
                self.heat = heat
        if n_people:
            self.last_seen_person = now
        mode = "ACTIVE" if now - self.last_seen_person < SCH.get("idle_after", 10) else "IDLE"
        if mode != self.mode:
            log.info("MODE  %s -> %s", self.mode, mode)
            self.mode = mode

    def sleep_time(self, loop_started):
        """IDLE: look for people once per interval. ACTIVE: cap the frame rate (cooler Pi);
        when hot, cap it lower still."""
        if self.mode == "IDLE":
            target = SCH.get("idle_interval", 1.0)
        else:
            target = 1.0 / SCH.get("max_fps", 3)
            if self.heat == "hot":
                target *= 2
        return max(0.0, target - (time.time() - loop_started))

    def objects_due(self, frame_no):
        # Objects keep running when hot (less often): the firmware already caps the Pi at ~85 C, and pausing
        # them left the dashboard with no objects at all on a warm day.
        every = OBJ.get("every", MOD["objects_every"]) * {"ok": 1, "warm": 2, "hot": 3}[self.heat]
        return self.mode == "ACTIVE" and obj_model is not None and frame_no % every == 0

    def heavy_tasks(self, p):
        """Which heavy per-person models to run for this person now, and why others are skipped."""
        self.turn += 1
        run, skip = [], {}
        if self.heat == "hot":
            skip["all heavy"] = f"Pi hot {self.temp:.0f}C"
        elif self.heat == "warm" and self.turn % 2:
            skip["all heavy"] = f"Pi warm {self.temp:.0f}C (every 2nd turn)"
        else:
            facing = all(kp(p, i, .5) is not None for i in (NOSE, LEYE, REYE))
            big = (p.box[2] - p.box[0]) > 60
            if face_mp is None:
                skip["face"] = "not installed"
            elif not facing:
                skip["face"] = "not facing camera"
            elif not big:
                skip["face"] = "too far"
            else:
                run.append("face")
            hands_up = any(kp(p, w_, .4) is not None and kp(p, e, .4) is not None and kp(p, w_, .4)[1] < kp(p, e, .4)[1]
                           for w_, e in ((LWRI, LELB), (RWRI, RELB)))
            if gest_mp is None:
                skip["gesture"] = "not installed"
            elif not (hands_up or p.hand_raised):
                skip["gesture"] = "hands down"
            else:
                run.append("gesture")
            due_ppe = time.time() - p.ppe.at >= PPE.get("every_s", 4)
            due_clo = time.time() - p.clothing_at >= CLO.get("every_s", 20)
            tall = (p.box[3] - p.box[1]) >= PPE.get("min_person_px", 120)
            if ppe_model is None:
                skip["ppe"] = "not installed"
            elif not due_ppe:
                skip["ppe"] = "recent result reused"
            else:
                run.append("ppe")
            if seg_model is None:
                skip["clothing"] = "not installed"
            elif not tall:
                skip["clothing"] = "person too small / hidden"
            elif not due_clo:
                skip["clothing"] = "recent result reused"
            elif "ppe" in run:
                skip["clothing"] = "next turn (one new model per frame)"
            else:
                run.append("clothing")
            fb = p.face_box if time.time() - p.face_at < 3 else p.ppe.face if time.time() - p.ppe.at < 6 else None
            if gender_model is None:
                skip["gender"] = "off"
            elif fb is None or (fb[3] - fb[1]) < GEN.get("min_face_px", 45):
                skip["gender"] = "face not clearly visible"
            elif time.time() - p.gender_at < GEN.get("every_s", 6):
                skip["gender"] = "recent result reused"
            else:
                run.append("gender")
            if movinet is None:
                skip["activity"] = "not installed"
            elif p.moving and p.posture == "standing":
                skip["activity"] = "walking (already known)"
            else:
                run.append("activity")
        self.plan = {"mode": self.mode, "temp": round(self.temp, 1), "heat": self.heat, "person": p.id,
                     "ran": run, "skipped": skip}
        return run


MM = None


# ------------------------------------------------------------------ smart table
def table_step(frame, now, seen):
    """Runs the already-loaded YOLO11n on the enlarged table crop every scan_every_s seconds - also in
    IDLE mode, so food left on an empty table is noticed - and feeds table_monitor every loop."""
    h, w = frame.shape[:2]
    scan_s = float(TBL.get("scan_every_s", 2.0)) * (2 if MM.heat == "warm" else 1)
    if obj_model is not None and MM.heat != "hot" and now - table_cache["t"] >= scan_s:
        t0, dets = time.perf_counter(), []
        for _, x1, y1, x2, y2 in TMON.crop_regions(w, h):
            r = obj_model.predict(frame[y1:y2, x1:x2], imgsz=int(TBL.get("crop_imgsz", 640)),
                                  conf=float(TBL.get("detect_conf", 0.25)), verbose=False)[0]
            for c, cf, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.cpu().numpy()):
                dets.append({"label": r.names[int(c)], "conf": float(cf),
                             "box": [b[0] + x1, b[1] + y1, b[2] + x1, b[3] + y1]})
        table_cache.update(t=now, dets=dets)
        timing("table_crop", (time.perf_counter() - t0) * 1000)
    ye_s = float(TBL.get("yoloe_every_s", 6.0)) * (2 if MM.heat == "warm" else 1)
    if MM.heat != "hot" and now - yoloe_cache["t"] >= ye_s and yoloe_model() is not None:
        t0, dets = time.perf_counter(), []
        regions = [(None, 0, 0, w, h)] if TBL.get("yoloe_full_frame") else TMON.crop_regions(w, h)
        for _, x1, y1, x2, y2 in regions:
            r = yoloe_cache["model"].predict(frame[y1:y2, x1:x2], imgsz=int(TBL.get("yoloe_imgsz", 640)),
                                             conf=0.2, verbose=False)[0]
            for c, cf, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.cpu().numpy()):
                lab = r.names[int(c)]
                dets.append({"label": YOLOE_RENAME.get(lab, lab), "conf": float(cf),
                             "box": [b[0] + x1, b[1] + y1, b[2] + x1, b[3] + y1]})
        yoloe_cache.update(t=now, dets=dets)
        timing("yoloe_table", (time.perf_counter() - t0) * 1000)
    if now - table_cache["t"] > scan_s * 3:            # scans paused (hot) and cache too old: no object evidence
        objs = []
    else:
        objs = table_cache["dets"] + [{"label": d["label"], "conf": d["conf"], "box": list(d["box"])}
                                      for d in objects_detail if not d.get("src")]
        if now - yoloe_cache["t"] <= ye_s * 3:
            objs += yoloe_cache["dets"]
    with lock:
        ppl = [{"id": pid, "box": list(people[pid].box), "kps": people[pid].kps, "kconf": people[pid].kconf,
                "posture": people[pid].posture, "conf": 1.0,
                "gender": A.gender_summary(people[pid].gender_votes, GEN) if gender_model else None,
                # strong: food in hand (near_objects) or activity model says eating/dining
                "eating": "eating" in people[pid].near or any(w in (people[pid].action or "") for w in ("eating", "dining")),
                # weak: hand at mouth (only counts while food is on the table)
                "eating_hint": time.time() < people[pid].mouth_until and people[pid].mouth_what == "Eating"}
               for pid in seen if pid in people]
    if IDM is not None:                       # numbers come from identity_step (runs for everyone)
        for q in ppl:
            q["person_no"] = IDM.person_no(q["id"])
    if HM is not None and MM.heat != "hot":
        t0 = time.perf_counter()
        for q in ppl:                       # check each person about once per second, hold a hit for 5 s
            last, until = hm_last.get(q["id"], (0.0, 0.0))
            if now - last >= float(TBL.get("eating_check_every_s", 1.0)):
                res = HM.check(crop(frame, q["box"], 0.05))
                until = now + RULES.get("hold_seconds", 5) if res["hand_at_mouth"] else until
                hm_last[q["id"]] = (now, until)
            q["eating_hint"] = q["eating_hint"] or now < until
        timing("eating_check", (time.perf_counter() - t0) * 1000)
    TMON.update(frame, objs, ppl, now)


def identity_step(frame, now, seen):
    """Same person leaving and coming back = same Person number (body + clothes, face, gender check).
    Runs for everyone, with or without a table zone."""
    load_identity()
    if IDM is None or MM.heat == "hot":
        return
    t0 = time.perf_counter()
    with lock:
        todo = [(pid, list(people[pid].box), A.gender_summary(people[pid].gender_votes, GEN) if gender_model else None)
                for pid in seen if pid in people]
    for pid, box, g in todo:
        IDM.observe(pid, crop(frame, box, 0.08), now, gender=g, box=box, frame_wh=(frame.shape[1], frame.shape[0]))
    for tid in [tid for tid, st in IDM.tracks.items() if now - st["last"] > RULES["forget_after"]]:
        IDM.track_lost(tid, now)
    timing("identity", (time.perf_counter() - t0) * 1000)


# ------------------------------------------------------------------ room inventory
INVCFG = CFG.setdefault("inventory", {})
INV = {"t": 0.0, "counts": {}, "boxes": [], "ms": None, "source": None, "error": None}
INV_NAMES = {"red bottle": "bottle", "water bottle": "bottle", "computer monitor": "monitor", "office chair": "chair",
             "computer mouse": "mouse"}


def inventory_snapshot():
    """Full-resolution still from the IP camera (Dahua snapshot.cgi, same login as RTSP); None if not available."""
    import urllib.parse as up
    url = INVCFG.get("snapshot_url")
    if not url and CAM.get("source") == "rtsp":
        host = up.urlparse(CAM["rtsp_url"].replace("{password}", "x")).hostname
        url = f"http://{host}/cgi-bin/snapshot.cgi?channel=1"
    if not url:
        return None
    user = up.urlparse(CAM.get("rtsp_url", "rtsp://admin@x").replace("{password}", "x")).username or "admin"
    pw = (BASE / "camera.secret").read_text().strip() if (BASE / "camera.secret").exists() else ""
    mgr = urllib.request.HTTPPasswordMgrWithDefaultRealm(); mgr.add_password(None, url, user, pw)
    opener = urllib.request.build_opener(urllib.request.HTTPDigestAuthHandler(mgr))
    with opener.open(url, timeout=10) as r:
        return cv2.imdecode(np.frombuffer(r.read(), np.uint8), cv2.IMREAD_COLOR)


def inventory_loop():
    """Objects hardly move, so a slow but thorough scan is enough: every_s seconds, full resolution, room words."""
    path = BASE / INVCFG.get("model", "models/yoloe/yoloe-11s-room.pt")
    if not INVCFG.get("enabled", True) or not path.exists():
        log.info("[--]  room inventory off (%s)", "disabled" if path.exists() else f"{path.name} missing")
        return
    from ultralytics import YOLOE
    model = YOLOE(str(path))
    log.info("[ok]  room inventory loaded (%s)", ", ".join(dict.fromkeys(INV_NAMES.get(n, n) for n in model.names.values())))
    every, cls_conf = float(INVCFG.get("every_s", 45)), INVCFG.get("class_conf", {"bottle": 0.15})
    while True:
        time.sleep(max(5.0, every - (time.time() - INV["t"])) if INV["t"] else 20)
        if MM is None or MM.heat == "hot":
            continue
        try:
            t0 = time.perf_counter()
            img, src = None, "snapshot"
            try:
                img = inventory_snapshot()
            except Exception as e:
                INV["error"] = f"snapshot: {e}"
            if img is None:
                img, src = (cam.frame.copy() if cam.frame is not None else None), "stream"
            if img is None:
                continue
            r = model.predict(img, imgsz=int(INVCFG.get("imgsz", 1280)), conf=0.1, verbose=False)[0]
            fh, fw = (cam.frame.shape[:2] if cam.frame is not None else img.shape[:2])
            sx, sy = fw / img.shape[1], fh / img.shape[0]          # snapshot -> analysed-stream coordinates
            counts, boxes = Counter(), []
            for k, cf, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.cpu().numpy()):
                lab = INV_NAMES.get(r.names[int(k)], r.names[int(k)])
                if lab == "person" or cf < cls_conf.get(lab, float(INVCFG.get("conf", 0.25))):
                    continue
                counts[lab] += 1
                boxes.append({"label": lab, "conf": round(float(cf), 2),
                              "box": [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]})
            INV.update(t=time.time(), counts=dict(counts), boxes=boxes, source=src, error=None,
                       ms=round((time.perf_counter() - t0) * 1000))
            timing("room_inventory", INV["ms"])
        except Exception as e:
            INV["error"] = str(e)
            log.warning("room inventory failed: %s", e)


def inventory_fresh():
    return INV["t"] and time.time() - INV["t"] < float(INVCFG.get("every_s", 45)) * 3


def object_counts(det):
    """Objects in view: quick live counts, with the thorough full-resolution inventory replacing room items."""
    cur = Counter(d["label"] for d in det)
    if inventory_fresh():
        for lab in ("tv", "chair", "laptop", "mouse", "keyboard", "bottle", "cup", "cell phone"):
            cur.pop(lab, None)
        cur.update(INV["counts"])
    return cur


# ------------------------------------------------------------------ main loop
def analysis_loop(cam):
    global latest_jpeg, fps_now, objects_now, latest_raw, objects_detail, latest_raw_jpeg
    frame_no, rr, last_seq, t_fps, n_fps = 0, 0, -1, time.time(), 0
    while True:
        if cam.frame is None or cam.seq == last_seq:
            time.sleep(0.01)
            continue
        last_seq, frame = cam.seq, cam.frame.copy()
        latest_raw = frame.copy()
        now = loop_start = time.time()
        if TMON is not None and frame_no % 5 == 0:
            latest_raw_jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
        today = datetime.now().strftime("%Y-%m-%d")
        if today != stats["date"]:
            stats.update(peak=0, unique=set(), date=today)
            obj_stats.update(seen={}, unique={}, date=today)

        t = time.perf_counter()
        r = pose_model.track(frame, persist=True, tracker=str(BASE / "tracker.yaml"), imgsz=MOD["imgsz"],
                             conf=MOD["person_conf"], classes=[0], verbose=False)[0]
        timing("pose+track", (time.perf_counter() - t) * 1000)
        if frame_no == 0:
            log.info("STARTUP first frame analysed %.0fs after launch (%d people)", time.time() - T0,
                     0 if r.boxes is None else len(r.boxes))
        seen = []
        if r.boxes is not None and r.boxes.id is not None:
            ids = r.boxes.id.int().tolist()
            boxes = r.boxes.xyxy.cpu().numpy()
            kxy = r.keypoints.xy.cpu().numpy()
            kcf = r.keypoints.conf.cpu().numpy() if r.keypoints.conf is not None else np.ones(kxy.shape[:2])
            with lock:
                for pid, box, k, kc in zip(ids, boxes, kxy, kcf):
                    pid = alias.get(pid, pid)
                    p = people.get(pid)
                    if p is None:
                        old = reidentify(box, now)
                        if old is not None:              # same seat/place as someone just lost -> same person
                            alias[pid] = old.id
                            log.info("RE-ID  track %d -> person #%d (%.0fs gap)", pid, old.id, now - old.last)
                            p, pid = old, old.id
                        else:
                            p = people[pid] = Person(pid, now)
                            p.hits = 0
                    p.hits += 1
                    if p.hits == SCH.get("confirm_frames", 3):   # confirmed person, not a flicker
                        stats["unique"].add(pid)
                        log.info("ENTER  person #%d", pid)
                        event_log("enter", p)
                    p.box, p.kps, p.kconf, p.last = box, k, kc, now
                    cx, cy = (box[0] + box[2]) / 2, box[3]
                    p.trail.append((cx, cy))
                    if p.hits >= SCH.get("confirm_frames", 3):
                        heat_add(cx, cy, frame.shape[1], frame.shape[0])
                    if len(p.trail) >= 5:
                        (ax, ay), (bx, by) = p.trail[-5], p.trail[-1]
                        speed = math.hypot(bx - ax, by - ay) / frame.shape[1] / max(0.2, 4 / max(fps_now, 0.5))
                        p.moving = speed > RULES["still_speed"]
                    if p.moving:
                        p.still_since = now
                    post = posture(p, objects_now, (frame.shape[1], frame.shape[0]))
                    if post == "upper":
                        # only head/shoulders visible: someone who stays in one place for a while at a desk is
                        # seated (standing people move); until then keep what we had, or judge by the box shape
                        bw, bh = box[2] - box[0], box[3] - box[1]
                        if now - p.still_since >= RULES.get("seated_after_still_s", 5):
                            post = "sitting"
                        elif p.moving:
                            post = "standing"
                        elif p.posture in ("sitting", "standing"):
                            post = p.posture
                        else:
                            post = "sitting"                      # not moving, behind a desk: seated
                    p.posture_hist.append(post)   # majority of the last 5 checks
                    p.posture = Counter(p.posture_hist).most_common(1)[0][0]
                    nose, lw, rw = kp(p, NOSE, .3), kp(p, LWRI, .3), kp(p, RWRI, .3)
                    p.hand_raised = nose is not None and any(w_ is not None and w_[1] < nose[1] for w_ in (lw, rw))
                    seen.append(pid)

        MM.update(len(seen), now)
        heat_roll()
        if now - HEAT["saved"] > 120:
            HEAT["saved"] = now; heat_save()
        if MM.mode == "IDLE" and OBJ.get("clear_when_idle", False):
            objects_now, objects_detail = [], []
        if MM.objects_due(frame_no):
            t = time.perf_counter()
            kw = dict(imgsz=MOD["imgsz"], conf=OBJ.get("conf", 0.3), iou=OBJ.get("iou", 0.6), verbose=False)
            o = (obj_model.track(frame, persist=True, tracker=str(BASE / "tracker_objects.yaml"), **kw)
                 if OBJ.get("track", True) else obj_model(frame, **kw))[0]
            timing("objects", (time.perf_counter() - t) * 1000)
            names = o.names
            ids = o.boxes.id.int().tolist() if o.boxes.id is not None else [None] * len(o.boxes)
            det = []
            for c, cf, b, tid in zip(o.boxes.cls.tolist(), o.boxes.conf.tolist(), o.boxes.xyxy.cpu().numpy(), ids):
                lab = names[int(c)]
                if lab == "person" or cf < (OBJ.get("class_conf") or {}).get(lab, 0):
                    continue
                det.append({"label": lab, "conf": round(float(cf), 2), "box": b, "id": tid, "zone": zone_of(b)})
                if tid is not None:      # unique count: one object track counts once, after N sightings
                    key = (lab, tid)
                    n = obj_stats["seen"][key] = obj_stats["seen"].get(key, 0) + 1
                    if n == OBJ.get("confirm", 3):
                        obj_stats["unique"].setdefault(lab, set()).add(tid)
            det += extra_objects(frame, det)
            objects_detail = det
            objects_now = [(d["label"], d["box"]) for d in det]
        with lock:
            for pid in seen:
                people[pid].near = near_objects(people[pid], objects_now)
                hand_at_mouth(people[pid], objects_now, now)
                phone_pose(people[pid], now)
            update_groups(seen, now)
        if ALERTS is not None:
            try:
                for pid in seen:
                    if people[pid].hits >= SCH.get("confirm_frames", 3):
                        ALERTS.fall_step(people[pid], frame, now)
                if seen:                                   # one face check per frame, round robin
                    q = people[seen[frame_no % len(seen)]]
                    if q.hits >= SCH.get("confirm_frames", 3):
                        ALERTS.face_step(q, frame, now)
                ALERTS.safety_step(frame, seen, now)
            except Exception as e:
                log.warning("notifications failed: %s", e)

        # heavy per-person models: one person per frame, round robin
        if seen:
            p = people[seen[rr % len(seen)]]
            rr += 1
            tasks = MM.heavy_tasks(p)
            if "gesture" not in tasks:
                p.gesture = ""
            for name, fn, args in (("face", run_face, (p, frame, now)), ("gesture", run_gesture, (p, frame)),
                                   ("activity", run_movinet, (p, frame)), ("ppe", run_ppe, (p, frame)),
                                   ("clothing", run_cloth, (p, frame)), ("gender", run_gender, (p, frame))):
                if name in tasks:
                    try:
                        t = time.perf_counter()
                        ms = fn(*args)
                        timing(name, ms if isinstance(ms, float) and ms else (time.perf_counter() - t) * 1000)
                    except Exception as e:
                        log.warning("%s failed for #%d: %s", name, p.id, e)

        if seen:
            try:
                identity_step(frame, now, seen)
            except Exception as e:
                log.warning("identity failed: %s", e)
        if TMON is not None and TMON.tables:
            try:
                table_step(frame, now, seen)
            except Exception as e:
                log.warning("table analysis failed: %s", e)

        with lock:
            active = [p for p in people.values() if now - p.last < seen_window(RULES.get("show_seconds", 5)) and p.hits >= SCH.get("confirm_frames", 3)]
            stats["peak"] = max(stats["peak"], len(active))
            for p in active:                         # log state changes
                key = p.summary()
                if key != p.state_key:
                    p.state_key = key
                    log.info("#%-3d %s", p.id, key)
                    event_log("state", p, key)
            for pid in [pid for pid, p in people.items() if now - p.last > RULES["forget_after"]]:
                p = people.pop(pid)
                for k in [k for k, v in alias.items() if v == pid]:
                    alias.pop(k)
                if p.hits >= SCH.get("confirm_frames", 3):
                    log.info("LEAVE  person #%d (was here %ds)", pid, now - p.first)
                    event_log("leave", p, f"{int(now - p.first)}s")
            view = draw(frame, objects_now)
        latest_jpeg = cv2.imencode(".jpg", view, [cv2.IMWRITE_JPEG_QUALITY, 75])[1].tobytes()
        frame_no += 1
        n_fps += 1
        if now - t_fps >= 2:
            fps_now, n_fps, t_fps = n_fps / (now - t_fps), 0, now
        time.sleep(MM.sleep_time(loop_start))


# ------------------------------------------------------------------ system stats
def sys_loop():
    proc = psutil.Process()
    psutil.cpu_percent(None)
    while True:
        time.sleep(2)
        vm = psutil.virtual_memory()
        thr = ""
        try:
            import subprocess
            thr = subprocess.run(["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=2).stdout.strip()
        except Exception:
            pass
        if TMON is not None:
            TMON.stale()             # camera stopped -> tables uncertain, never empty
        sysinfo.update(cpu=psutil.cpu_percent(None), cpu_cores=psutil.cpu_percent(None, percpu=True),
                       ram_used_mb=round((vm.total - vm.available) / 2**20), ram_total_mb=round(vm.total / 2**20),
                       app_rss_mb=round(proc.memory_info().rss / 2**20), temp=round(cpu_temp(), 1),
                       throttled=thr.split("=")[-1] if thr else "?")


sysinfo = {}

# settings that may be changed from the dashboard: section -> key -> (type, min, max)
EDITABLE = {
    "scheduler": {"max_fps": (float, 0.5, 10), "confirm_frames": (int, 1, 30), "temp_warm": (float, 60, 90),
                  "temp_hot": (float, 65, 95)},
    "models": {"person_conf": (float, 0.1, 0.9)},
    "objects": {"every": (int, 1, 30), "conf": (float, 0.1, 0.9), "iou": (float, 0.3, 0.9), "confirm": (int, 1, 20)},
    "ppe": {"every_s": (float, 1, 120), "default_conf": (float, 0.2, 0.95), "vote_k": (int, 1, 10),
            "min_head_px": (int, 10, 300), "min_person_px": (int, 40, 600)},
    "clothing": {"every_s": (float, 5, 600), "size": (int, 128, 512)},
    "gender": {"every_s": (float, 2, 120), "min_face_px": (int, 20, 300), "min_votes": (int, 1, 10),
               "min_agree": (float, 0.5, 1.0), "min_prob": (float, 0.5, 0.95)},
}


def settings_view():
    return {sec: {k: CFG.get(sec, {}).get(k) for k in keys} for sec, keys in EDITABLE.items()}


# ------------------------------------------------------------------ web
from flask import Flask, Response, abort, jsonify, request, send_from_directory  # noqa: E402

app = Flask(__name__)


@app.route("/")
def index():
    return Response((BASE / "dashboard.html").read_text(encoding="utf-8"), mimetype="text/html")


@app.route("/api/tables", methods=["GET"])
def api_tables():
    if TMON is None:
        return jsonify(enabled=False, tables=[], history=[])
    return jsonify(enabled=True,
                   tables=[dict(t.last, zone=t.zone, interaction_zone=t.inter, has_reference=t.ref is not None)
                           for t in TMON.tables],
                   history=list(table_events)[:50], table_crop_ms=timings.get("table_crop"),
                   rules={k: TMON.rules[k] for k in ("food_conf", "object_conf", "confirm_s", "clear_s",
                                                     "transition_s", "min_visibility")})


@app.route("/api/tables/zone", methods=["POST"])
def api_table_zone():
    """{"id": "table_1", "name": "Table 1", "zone": [[x,y],...] (0-1), "interaction_zone": optional, "delete": bool}"""
    global TMON
    b = request.get_json(force=True, silent=True) or {}
    tid = str(b.get("id") or "table_1")[:40]
    zone = b.get("zone") or []
    if not b.get("delete") and (len(zone) < 3 or not all(len(q) == 2 and 0 <= q[0] <= 1 and 0 <= q[1] <= 1 for q in zone)):
        return jsonify(error="zone needs 3+ points with x,y between 0 and 1"), 400
    tables = [t for t in (TBL.get("tables") or []) if t.get("id") != tid]
    if not b.get("delete"):
        entry = {"id": tid, "name": str(b.get("name") or tid)[:60],
                 "zone": [[round(float(x), 4), round(float(y), 4)] for x, y in zone]}
        if b.get("interaction_zone"):
            entry["interaction_zone"] = b["interaction_zone"]
        tables.append(entry)
    TBL["tables"], TBL["enabled"] = tables, True
    old = (yaml.safe_load(OVERRIDE.read_text()) or {}) if OVERRIDE.exists() else {}
    old.setdefault("table_monitor", {}).update(tables=tables, enabled=True)
    OVERRIDE.write_text(yaml.safe_dump(old, sort_keys=True))
    for f in (BASE / "table_refs").glob(f"{tid}_*.jpg"):           # zone redrawn: old reference view no longer valid
        f.unlink()
    TMON = TM.TableMonitor(TBL, table_event)          # rebuilt with the new zones (state restarts as uncertain)
    log.info("TABLE zones saved: %s", [t["id"] for t in tables])
    return api_tables()


@app.route("/api/tables/reference", methods=["POST"])
def api_table_reference():
    """Use the current camera picture as the 'empty table' reference (helps notice unknown objects)."""
    if TMON is None or latest_raw is None:
        return jsonify(error="no table zone or no camera picture"), 400
    tid = (request.get_json(force=True, silent=True) or {}).get("id")
    for t in TMON.tables:
        if tid in (None, t.id):
            t.set_reference(latest_raw)
    return api_tables()


# ---------------------------------------------------------------- test recordings (plain camera picture)
REC = {"active": False, "file": None, "analysed": None, "frames": 0, "seconds": 0, "started": None, "error": None,
       "size_mb": 0.0, "analysed_mb": 0.0}


def record_loop(seconds, fps):
    """Writes the raw camera picture (no drawings) straight from the camera thread, so it is not limited
    by the analysis speed. Used to test identity / eating offline with replay_table.py."""
    rec_dir = BASE / "recordings"
    rec_dir.mkdir(exist_ok=True)
    stamp = f"{datetime.now():%Y%m%d_%H%M%S}"
    path, apath = rec_dir / f"rec_{stamp}.mp4", rec_dir / f"rec_{stamp}_analysed.mp4"
    writer, awriter, t_end, last_seq = None, None, time.time() + seconds, -1
    REC.update(active=True, file=path.name, analysed=apath.name, frames=0, seconds=seconds,
               started=datetime.now().isoformat(timespec="seconds"), error=None, size_mb=0.0, analysed_mb=0.0)
    log.info("REC   start %s (%ds @ %d fps)", path.name, seconds, fps)
    try:
        while time.time() < t_end:
            t0 = time.time()
            f = cam.frame
            if f is not None and cam.seq != last_seq:
                last_seq = cam.seq
                if writer is None:
                    h, w = f.shape[:2]
                    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
                writer.write(f)
                REC["frames"] += 1
                jpg = latest_jpeg                       # what the Pi draws: zones, table state, boxes, people
                if jpg is not None:
                    a = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                    if a is not None:
                        if awriter is None:
                            ah, aw = a.shape[:2]
                            awriter = cv2.VideoWriter(str(apath), cv2.VideoWriter_fourcc(*"mp4v"), fps, (aw, ah))
                        awriter.write(a)
            time.sleep(max(0.0, 1.0 / fps - (time.time() - t0)))
    except Exception as e:
        REC["error"] = str(e)
        log.warning("REC   failed: %s", e)
    finally:
        if writer is not None:
            writer.release()
        if awriter is not None:
            awriter.release()
        REC.update(active=False, size_mb=round(path.stat().st_size / 2**20, 1) if path.exists() else 0.0,
                   analysed_mb=round(apath.stat().st_size / 2**20, 1) if apath.exists() else 0.0)
        log.info("REC   done %s: %d frames, %.1f MB", path.name, REC["frames"], REC["size_mb"])
        for old in sorted(rec_dir.glob("rec_*.mp4"))[:-20]:          # keep the last 10 recordings (2 files each)
            old.unlink()


@app.route("/api/record", methods=["GET", "POST"])
def api_record():
    if request.method == "POST":
        if REC["active"]:
            return jsonify(error="already recording", **REC), 409
        b = request.get_json(force=True, silent=True) or {}
        seconds = int(min(600, max(5, float(b.get("seconds", 120)))))
        fps = int(min(15, max(2, float(b.get("fps", 8)))))
        threading.Thread(target=record_loop, args=(seconds, fps), daemon=True).start()
        time.sleep(0.2)
    return jsonify(**REC, left_s=max(0, int(REC["seconds"] - (time.time() - datetime.fromisoformat(REC["started"]).timestamp())))
                   if REC["active"] and REC["started"] else 0)


@app.route("/recordings/<name>")
def recording_file(name):
    """Download a test recording (plain or analysed)."""
    import re as _re
    if not _re.fullmatch(r"rec_\d{8}_\d{6}(_analysed)?\.mp4", name):
        abort(404)
    return send_from_directory(BASE / "recordings", name, as_attachment=True, mimetype="video/mp4")


@app.route("/frame.jpg")
def frame_jpg():
    """Plain camera picture without drawings (for drawing the table zone)."""
    jpg = latest_raw_jpeg
    if jpg is None and latest_raw is not None:
        jpg = cv2.imencode(".jpg", latest_raw)[1].tobytes()
    if jpg is None:
        return Response(status=503)
    return Response(jpg, mimetype="image/jpeg", headers={"Cache-Control": "no-store"})


@app.route("/heatmap.jpg")
def heatmap_jpg():
    """Occupancy heatmap for the day, overlaid on the current camera view."""
    with lock:
        base = None if latest_raw is None else latest_raw.copy()
    img = heat_render(base)
    if img is None:
        return Response(status=503)
    return Response(cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes(),
                    mimetype="image/jpeg", headers={"Cache-Control": "no-store"})


@app.route("/raw")
def raw_video():
    """Plain camera picture straight from the camera thread - no analysis, no boxes (for the Camera page)."""
    fps = float(CAM.get("raw_fps", 8))

    def gen():
        last = -1
        while True:
            t0 = time.time()
            f, seq = cam.frame, cam.seq
            if f is not None and seq != last:
                last = seq
                jpg = cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, int(CAM.get("raw_jpeg_quality", 85))])[1].tobytes()
                yield (b"--f\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode()
                       + b"\r\n\r\n" + jpg + b"\r\n")
            time.sleep(max(0.01, 1.0 / fps - (time.time() - t0)))
    return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=f")


@app.route("/video")
def video():
    def gen():
        last = None
        while True:
            jpg = latest_jpeg
            if jpg is not None and jpg is not last:          # only send new frames
                last = jpg
                yield (b"--f\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode()
                       + b"\r\n\r\n" + jpg + b"\r\n")
            time.sleep(0.05)
    return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=f")


@app.route("/api/alerts")
def api_alerts():
    """Notifications (fall, unknown person, smoking, fire) newer than ?since=<unix time>; the edge app polls this."""
    if ALERTS is None:
        return jsonify({"alerts": [], "enabled": []})
    try:
        since = float(request.args.get("since", 0))
    except ValueError:
        since = 0.0
    return jsonify({"alerts": ALERTS.since(since), "enabled": [k for k, v in ALERTS.on.items() if v]})


@app.route("/alerts/<name>")
def alert_image(name):
    if ALERTS is None or not re.fullmatch(r"[0-9]{8}-[0-9]{6}-[a-z_]+-[0-9a-f]{4}\.jpg", name):
        abort(404)
    return send_from_directory(ALERTS.dir, name, mimetype="image/jpeg")


@app.route("/api/cabin")
def api():
    now = time.time()
    with lock:
        act = [p for p in people.values() if now - p.last < seen_window(RULES.get("show_seconds", 5)) and p.hits >= SCH.get("confirm_frames", 3)]
        det = list(objects_detail)
        cur = object_counts(det)
        zones = {}
        for d in det:
            if d["zone"]:
                zones.setdefault(d["zone"], Counter())[d["label"]] += 1
        return jsonify(
            time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"), in_cabin=len(act), peak_today=stats["peak"],
            visitors_today=len(stats["unique"]), fps=round(fps_now, 1), camera_error=cam.error,
            manager=MM.plan or {"mode": MM.mode, "temp": round(MM.temp, 1), "heat": MM.heat},
            modules={"pose+tracking": True, "objects": obj_model is not None, "face": face_mp is not None,
                     "gesture": gest_mp is not None, "activity(MoViNet)": movinet is not None,
                     "ppe(SH17)": ppe_model is not None, "gender(estimate)": gender_model is not None, "clothing(SegFormer)": seg_model is not None},
            inventory={"counts": INV["counts"], "age_s": round(time.time() - INV["t"]) if INV["t"] else None,
                       "source": INV["source"], "ms": INV["ms"], "error": INV["error"]},
            objects={"current": dict(cur.most_common()),
                     "unique_today": {k: len(v) for k, v in sorted(obj_stats["unique"].items())},
                     "zones": {z: dict(c) for z, c in zones.items()},
                     "list": [{"label": d["label"], "conf": d["conf"], "id": d["id"], "zone": d["zone"],
                               "box": [int(v) for v in d["box"]]} for d in det]},
            system={**sysinfo, "fps": round(fps_now, 1), "timings_ms": dict(timings)},
            tables=[dict(t.last) for t in TMON.tables] if TMON is not None else [],
            people=[{"person_no": IDM.person_no(p.id) if IDM is not None else None, "id": p.id,
                     "name": getattr(p, "staff_name", None),             # enrolled staff recognised by face "minutes": int((now - p.first) // 60), "seen_ago": round(now - p.last, 1), "posture": p.posture, "moving": p.moving,
                     "still_s": int(now - p.still_since) if not p.moving else 0,
                     "idle": (not p.moving) and p.posture == "sitting" and (now - p.still_since) >= RULES.get("idle_minutes", 3) * 60,
                     "hand_raised": p.hand_raised, "near": p.near, "action": p.action,
                     "action_conf": int(p.action_conf * 100), "attention": p.attention, "drowsy": p.drowsy,
                     "talking": p.talking, "gesture": p.gesture, "doing": p.doing(),
                     "ppe": p.ppe_list(), "ppe_checked_s": int(now - p.ppe.at) if p.ppe.at else None,
                     "clothing": p.clothing, "clothing_text": p.clothing_text(),
                     "gender_estimate": A.gender_summary(p.gender_votes, GEN) if gender_model else None,
                     "summary": p.summary()} for p in act])


@app.route("/api/settings", methods=["GET", "POST"])
def settings():
    if request.method == "POST":
        body, saved, errors = request.get_json(force=True, silent=True) or {}, {}, []
        for sec, vals in body.items():
            for k, v in (vals or {}).items():
                spec = EDITABLE.get(sec, {}).get(k)
                if not spec:
                    errors.append(f"{sec}.{k} not editable"); continue
                typ, lo, hi = spec
                try:
                    v = typ(v)
                except (TypeError, ValueError):
                    errors.append(f"{sec}.{k}: bad value"); continue
                v = min(hi, max(lo, v))
                CFG.setdefault(sec, {})[k] = v
                saved.setdefault(sec, {})[k] = v
        if saved:
            old = (yaml.safe_load(OVERRIDE.read_text()) or {}) if OVERRIDE.exists() else {}
            for sec, vals in saved.items():
                old.setdefault(sec, {}).update(vals)
            OVERRIDE.write_text(yaml.safe_dump(old, sort_keys=True))
            log.info("SETTINGS changed: %s", json.dumps(saved))
        return jsonify(saved=saved, errors=errors, settings=settings_view())
    return jsonify(settings_view())


@app.route("/person/<int:pid>.jpg")
def person_photo(pid):
    """Live cropped photo of one person."""
    with lock:
        p = people.get(pid)
        frame = latest_raw
        box = None if p is None else p.box
    if frame is None or box is None:
        return Response(status=404)
    c = crop(frame, box, 0.08)
    if c is None:
        return Response(status=404)
    h, w = c.shape[:2]
    c = cv2.resize(c, (int(w * 220 / h), 220)) if h else c
    return Response(cv2.imencode(".jpg", c, [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes(), mimetype="image/jpeg",
                    headers={"Cache-Control": "no-store"})


if __name__ == "__main__":
    MM = ModelManager()
    heat_load()
    threading.Thread(target=sys_loop, daemon=True).start()
    cam = Camera()
    cam.start()
    threading.Thread(target=analysis_loop, args=(cam,), daemon=True).start()
    threading.Thread(target=load_optional, daemon=True, name="load-optional").start()
    threading.Thread(target=inventory_loop, daemon=True, name="inventory").start()
    log.info("STARTUP tracking started %.0fs after launch (torch threads: %d)", time.time() - T0, TORCH_THREADS)
    log.info("Cabin Monitor running: http://<pi-ip>:%d  (Ctrl+C to stop)", CFG["server"]["port"])
    app.run(host="0.0.0.0", port=int(CFG["server"]["port"]), threaded=True)
