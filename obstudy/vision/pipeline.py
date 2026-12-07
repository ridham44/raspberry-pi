"""Analysis loop: pose + ByteTrack every analysed frame, object model every few frames, capped at target_fps.

The newest camera frame is analysed and older ones are skipped, so a slow PC lowers the analysis rate
instead of building up a delay. Results are kept in memory only (nothing is stored in phase 1).
"""
import logging
import threading
import time
from collections import deque

import cv2
import numpy as np

from common.config import resolve
from vision import models

log = logging.getLogger("vision")

SKELETON = [(5, 6), (5, 7), (7, 9), (6, 8), (8, 10), (5, 11), (6, 12), (11, 12), (11, 13), (13, 15), (12, 14), (14, 16)]
HEAD = (0, 1, 2, 3, 4)                    # nose, eyes, ears


class VisionWorker(threading.Thread):
    def __init__(self, cfg, source, dev):
        super().__init__(daemon=True, name="vision")
        self.cfg, self.vc, self.source, self.dev = cfg, cfg["vision"], source, dev
        models.set_threads(self.vc.get("threads", 0))
        self.pose = models.load(self.vc["pose_model"], "pose", dev["backend"], self.vc.get("imgsz", 640))
        self.obj = models.load(self.vc["object_model"], "detect", dev["backend"], self.vc.get("imgsz", 640))
        wanted = dict(cfg.get("objects", {}))
        if not cfg.get("features", {}).get("phone_use", False):
            wanted.pop("cell phone", None)
        self.obj_ids = {i: wanted[n] for i, n in self.obj.names.items() if n in wanted}
        self.lock = threading.Lock()
        self.result = None                    # latest analysed frame + people + objects
        self.paused = False
        self.fps = 0.0
        self.timings = {}
        self._stop = threading.Event()
        self._times = deque(maxlen=20)
        self._objects = []

    def stop(self):
        self._stop.set()

    def latest(self):
        with self.lock:
            return self.result

    def _timing(self, k, ms):
        self.timings[k] = round(ms if k not in self.timings else self.timings[k] * 0.8 + ms * 0.2, 1)

    def run(self):
        vc = self.vc
        min_dt = 1.0 / max(0.2, float(vc.get("target_fps", 3)))
        tracker = str(resolve(vc.get("tracker", "vision/bytetrack.yaml")))
        last_seq, n, t_last = -1, 0, 0.0
        while not self._stop.is_set():
            if self.paused:
                with self.lock:
                    self.result = None
                self._stop.wait(0.2)
                continue
            frame, seq, t_frame = self.source.latest()
            wait = min_dt - (time.time() - t_last)
            if frame is None or seq == last_seq or wait > 0:
                self._stop.wait(max(0.01, min(wait, 0.05)))
                continue
            last_seq, t_last = seq, time.time()
            try:
                t = time.perf_counter()
                r = self.pose.track(frame, persist=True, tracker=tracker, imgsz=vc.get("imgsz", 640),
                                    conf=vc.get("person_conf", 0.35), classes=[0], device=self.dev["device"],
                                    verbose=False)[0]
                self._timing("pose_track_ms", (time.perf_counter() - t) * 1000)
                people = []
                if r.boxes is not None and len(r.boxes):
                    ids = r.boxes.id.int().tolist() if r.boxes.id is not None else [None] * len(r.boxes)
                    boxes, confs = r.boxes.xyxy.cpu().numpy(), r.boxes.conf.cpu().numpy()
                    kp = r.keypoints.data.cpu().numpy() if r.keypoints is not None else None
                    for i, tid in enumerate(ids):
                        people.append({"tid": tid, "box": boxes[i].tolist(), "conf": float(confs[i]),
                                       "kpts": kp[i] if kp is not None else None})
                if self.obj_ids and n % int(vc.get("objects_every", 3)) == 0:
                    t = time.perf_counter()
                    o = self.obj.predict(frame, imgsz=vc.get("imgsz", 640), conf=vc.get("object_conf", 0.3),
                                         classes=list(self.obj_ids), device=self.dev["device"], verbose=False)[0]
                    self._timing("objects_ms", (time.perf_counter() - t) * 1000)
                    self._objects = [{"name": self.obj_ids[int(c)], "box": b.tolist(), "conf": float(s)}
                                     for b, c, s in zip(o.boxes.xyxy.cpu().numpy(), o.boxes.cls.cpu().numpy(),
                                                        o.boxes.conf.cpu().numpy())]
                n += 1
                self._times.append(time.time())
                if len(self._times) >= 2:
                    self.fps = (len(self._times) - 1) / (self._times[-1] - self._times[0])
                with self.lock:
                    self.result = {"frame": frame, "t": t_frame, "people": people, "objects": list(self._objects)}
            except Exception:
                log.exception("analysis failed on a frame")
                self._stop.wait(1)


# ---------------------------------------------------------------- preview drawing (local only, never stored)
def head_box(p, frame_shape):
    x1, y1, x2, y2 = p["box"]
    k = p.get("kpts")
    pts = [k[i][:2] for i in HEAD if k is not None and k[i][2] > 0.3]
    if len(pts) >= 2:
        pts = np.array(pts)
        cx, cy = pts.mean(axis=0)
        size = max(float(np.ptp(pts[:, 0])) * 1.9, (x2 - x1) * 0.35, 18)
        hx1, hy1, hx2, hy2 = cx - size / 2, cy - size * 0.6, cx + size / 2, cy + size * 0.55
    else:                                        # no face points: blur the top of the box
        hx1, hy1, hx2, hy2 = x1, y1, x2, y1 + (y2 - y1) * 0.25
    h, w = frame_shape[:2]
    return int(max(0, hx1)), int(max(0, hy1)), int(min(w, hx2)), int(min(h, hy2))


def annotate(res, blur=True, fps=0.0):
    f = res["frame"].copy()
    if blur:
        for p in res["people"]:
            x1, y1, x2, y2 = head_box(p, f.shape)
            if x2 - x1 > 4 and y2 - y1 > 4:
                roi = f[y1:y2, x1:x2]
                small = cv2.resize(roi, (max(1, (x2 - x1) // 10), max(1, (y2 - y1) // 10)))
                f[y1:y2, x1:x2] = cv2.resize(small, (x2 - x1, y2 - y1), interpolation=cv2.INTER_NEAREST)
    for o in res["objects"]:
        x1, y1, x2, y2 = map(int, o["box"])
        cv2.rectangle(f, (x1, y1), (x2, y2), (200, 170, 60), 1)
        cv2.putText(f, o["name"], (x1 + 2, y1 + 12), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (200, 170, 60), 1, cv2.LINE_AA)
    for p in res["people"]:
        x1, y1, x2, y2 = map(int, p["box"])
        col = (90, 200, 90)
        k = p.get("kpts")
        if k is not None:
            for a, b in SKELETON:
                if k[a][2] > 0.4 and k[b][2] > 0.4:
                    cv2.line(f, tuple(map(int, k[a][:2])), tuple(map(int, k[b][:2])), col, 1, cv2.LINE_AA)
        cv2.rectangle(f, (x1, y1), (x2, y2), col, 2)
        label = f"T{p['tid']}" if p["tid"] is not None else "?"
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
        cv2.rectangle(f, (x1, y1 - th - 6), (x1 + tw + 6, y1), col, -1)
        cv2.putText(f, label, (x1 + 3, y1 - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1, cv2.LINE_AA)
    cv2.putText(f, f"{len(res['people'])} people  {fps:.1f} fps", (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55,
                (255, 255, 255), 2, cv2.LINE_AA)
    return f
