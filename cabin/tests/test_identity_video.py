"""Identity test on the real 2-minute recording: the same person leaving and coming back must stay the same
Person; other people must get new numbers. Uses the real re-ID + face models.
Run:  .venv\\Scripts\\python tests\\test_identity_video.py
"""
import logging
import os
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ultralytics import YOLO  # noqa: E402
import ultralytics  # noqa: E402
from identity import IdentityManager  # noqa: E402

logging.basicConfig(level=logging.INFO, format="      %(message)s")
VIDEO = ROOT / "tests/data/rec_151152/rec_20261127_151152.mp4"
pose = YOLO(str(ROOT / "models/yolo11n-pose.pt"))
RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))


def main_person_crops(t_from, t_to, every_s=1.0):
    """(time, crop) of the biggest person, one per `every_s` seconds, from the video."""
    c = cv2.VideoCapture(str(VIDEO)); fps = c.get(cv2.CAP_PROP_FPS) or 8
    out, i = [], 0
    while True:
        ok, f = c.read()
        if not ok:
            break
        t = i / fps
        if t_from <= t <= t_to and i % max(1, round(fps * every_s)) == 0:
            r = pose(f, imgsz=640, conf=0.3, verbose=False)[0]
            if len(r.boxes):
                b = max(r.boxes.xyxy.cpu().numpy(), key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
                x1, y1, x2, y2 = [int(v) for v in b]
                out.append((t, f[max(0, y1):y2, max(0, x1):x2]))
        i += 1
    return out


def photo_people(name):
    img = cv2.imread(os.path.join(os.path.dirname(ultralytics.__file__), "assets", name))
    r = pose(img, imgsz=640, conf=0.5, verbose=False)[0]
    return [img[int(b[1]):int(b[3]), int(b[0]):int(b[2])] for b in r.boxes.xyxy.cpu().numpy()
            if (b[3] - b[1]) > 150]


with tempfile.TemporaryDirectory() as d:
    idm = IdentityManager(ROOT, d, log=logging.getLogger("id"))
    print("visit 1 (0-40 s) ...")
    for t, crop in main_person_crops(0, 40):
        idm.observe(1, crop, t)
    first = idm.person_no(1)
    idm.track_lost(1, 40)
    print("other people walk in (Ultralytics sample photos) ...")
    others, tid, t = [], 100, 50.0
    for img in ("bus.jpg", "zidane.jpg"):
        for crop in photo_people(img):
            for k in range(5):
                idm.observe(tid, crop, t + k * 1.6)
            others.append(idm.person_no(tid))
            idm.track_lost(tid, t + 8)
            tid += 1; t += 1
    print("visit 2 (80-120 s), new track ...")
    crops2 = main_person_crops(80, 120)
    # honest scores: compare the first 4 photos of visit 2 BEFORE they are added to anyone's record
    probe = {"body": [f for f in (idm.body.features(c) for _, c in crops2[:8:2]) if f is not None],
             "face": [e for e in (idm.face.embed(c) for _, c in crops2[:8:2]) if e is not None], "gender": None}
    s_self, why_self = idm.similarity(probe, first)
    s_other = [idm.similarity(probe, o)[0] for o in set(others) if o]
    for t, crop in crops2:
        idm.observe(2, crop, t + 100)
    second, score = idm.person_no(2), idm.match_score(2)

    check("visit 1 identified", first is not None, first)
    check("other people each got a NEW number (not Person %s)" % first,
          others and all(o not in (None, first) for o in others), others)
    check("other people are different from each other", len(set(others)) == len(others), others)
    check("same person returning (new track) -> same Person again", second == first, (first, second, score))
    if True:
        print(f"   returning visitor vs himself: {s_self:.2f} ({'; '.join(why_self)})")
        print(f"   returning visitor vs others : {', '.join(f'{x:.2f}' for x in s_other)}   (match needs >= {idm.match})")
        check("clear margin: self score far above best other", s_self - max(s_other or [0]) > 0.15,
              f"{s_self:.2f} vs {max(s_other or [0]):.2f}")

w = max(len(n) for n, _, _ in RESULTS)
for n, ok, dd in RESULTS:
    print(f"{'PASS' if ok else 'FAIL'}  {n:<{w}}  {'' if ok else dd}")
print(f"\n{sum(ok for _, ok, _ in RESULTS)}/{len(RESULTS)} passed")
sys.exit(0 if all(ok for _, ok, _ in RESULTS) else 1)
