#!/usr/bin/env python3
"""Live camera preview on the Pi's HDMI monitor with object-detection boxes (YOLOX, COCO 80 classes).

Works on Raspberry Pi OS Lite (no desktop needed): the picture is shown full-screen with DRM,
and the boxes/labels are drawn on a transparent overlay on top.

Run on the Pi (at the monitor's terminal):
    cd ~/RASPI2/camera-app
    python3 live_monitor.py                 # detect once per second (cooler)
    python3 live_monitor.py --interval 0    # detect as fast as possible (hotter)
Press Ctrl+C to quit. Detections are also logged to ~/RASPI2/videos/live_<date_time>.log
"""
import argparse
import logging
import signal
import sys
import time
from collections import Counter
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from detector import YoloxDetector

BASE = Path(__file__).resolve().parent

p = argparse.ArgumentParser(description="Live HDMI preview with object detection")
p.add_argument("--interval", type=float, default=1.0, help="seconds between detections (default 1.0; 0 = max speed)")
p.add_argument("--conf", type=float, default=0.45, help="minimum confidence 0-1")
p.add_argument("--rotate180", action="store_true", help="turn picture upside down")
p.add_argument("--only", nargs="*", help="only show these objects, e.g. --only person 'cell phone'")
args = p.parse_args()

log_dir = Path.home() / "RASPI2" / "videos"
log_dir.mkdir(parents=True, exist_ok=True)
log_path = log_dir / f"live_{datetime.now():%Y%m%d_%H%M%S}.log"
logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s", datefmt="%H:%M:%S",
                    handlers=[logging.StreamHandler(sys.stdout), logging.FileHandler(log_path)])
log = logging.getLogger()
logging.getLogger("picamera2").setLevel(logging.WARNING)

from libcamera import Transform, controls  # noqa: E402
from picamera2 import Picamera2, Preview  # noqa: E402

W, H = 1280, 960   # 4:3 = full sensor view (widest)
cam = Picamera2()
cfg = cam.create_preview_configuration(
    main={"size": (W, H), "format": "XRGB8888"},
    raw={"size": (1296, 972)},
    transform=Transform(hflip=1, vflip=1) if args.rotate180 else Transform(),
    controls={"AeExposureMode": controls.AeExposureModeEnum.Short, "Sharpness": 1.5,
              "NoiseReductionMode": controls.draft.NoiseReductionModeEnum.HighQuality})
cam.configure(cfg)
cam.start_preview(Preview.DRM)          # full-screen on the HDMI monitor
cam.start()
log.info("Loading YOLOX model ...")
det = YoloxDetector(BASE / "models" / "yolox_s.onnx", confidence=args.conf)
log.info("LIVE on HDMI monitor. Detect every %.1fs. Ctrl+C to quit. Log: %s", args.interval, log_path)

COLORS = {}


def color_for(label):
    if label not in COLORS:
        rng = np.random.default_rng(abs(hash(label)) % 2**32)
        COLORS[label] = tuple(int(c) for c in rng.integers(80, 256, 3)) + (255,)
    return COLORS[label]


running = True
signal.signal(signal.SIGINT, lambda *_: globals().update(running=False))
present, t0 = set(), time.time()
while running:
    start = time.time()
    frame = cam.capture_array()[:, :, :3]               # XRGB8888 -> BGR byte order for OpenCV
    dets = det.detect(np.ascontiguousarray(frame))
    if args.only:
        dets = [d for d in dets if d["label"] in args.only]
    ms = (time.time() - start) * 1000

    overlay = np.zeros((H, W, 4), np.uint8)              # transparent RGBA layer
    for d in dets:
        x, y, w, h = d["box"]
        col = color_for(d["label"])
        cv2.rectangle(overlay, (x, y), (x + w, y + h), col, 3)
        text = f"{d['label']} {int(d['conf'] * 100)}%"
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.8, 2)
        ty = max(th + 8, y)
        cv2.rectangle(overlay, (x, ty - th - 10), (x + tw + 10, ty), col, -1)
        cv2.putText(overlay, text, (x + 5, ty - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0, 255), 2, cv2.LINE_AA)
    counts = Counter(d["label"] for d in dets)
    summary = ", ".join(f"{n} {l}" for l, n in counts.most_common()) or "nothing"
    cv2.rectangle(overlay, (0, 0), (W, 44), (0, 0, 0, 170), -1)
    cv2.putText(overlay, f"{datetime.now():%H:%M:%S}  Seeing: {summary}", (12, 31),
                cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255, 255), 2, cv2.LINE_AA)
    cam.set_overlay(overlay)

    now = time.time() - t0
    for label in set(counts) - present:
        log.info("[%6.1fs] NEW   %d x %s (%d%%)", now, counts[label], label,
                 max(d["conf"] for d in dets if d["label"] == label) * 100)
    for label in present - set(counts):
        log.info("[%6.1fs] GONE  %s", now, label)
    present = set(counts)
    time.sleep(max(0.0, args.interval - (time.time() - start)))

cam.stop_preview()
cam.stop()
cam.close()
log.info("Stopped. Log saved: %s", log_path)
