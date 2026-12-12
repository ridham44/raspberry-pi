"""Safety notifications from the camera AI (11 Dec 2026, product feature):

  fall            a person goes from upright (standing / bending / sitting) to lying within a few seconds and stays
                  down: possible fall / health problem. Uses the pose model's keypoints, no extra model.
  unknown_person  a face that matches none of the staff the customer's admin enrolled on the website
                  (YuNet face detector + SFace face recogniser, the same models identity.py uses).
  smoking, fire   need a detector trained for cigarettes / fire / smoke (alerts.safety_model in cabin.yaml);
                  switched off while no such model is configured.

Each notification is written to CABIN_HOME/alerts/<id>.json + <id>.jpg (a small picture with the person or the fire
marked) and served at /api/alerts; the site's edge app uploads them to the cloud for the website.
Cooldowns stop the same thing being reported again and again.
"""
import fall_rules as FR
import json
import os
import secrets
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

UPRIGHT = ("standing", "bending", "sitting")
KINDS = ("fall", "unknown_person", "smoking", "fire")


class Alerts:
    def __init__(self, cfg, home, cam_name, base, log):
        self.cfg = cfg or {}
        self.on = {k: bool(self.cfg.get(k, k in ("fall", "unknown_person"))) for k in KINDS}
        self.cam = cam_name
        self.log = log
        self.dir = Path(home) / "alerts"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.recent = deque(maxlen=200)
        self.last = {}                                    # cooldown key -> time
        self.lock = threading.Lock()
        self._load_recent()
        # fall
        self.fall_window = float(self.cfg.get("fall_window_s", 4))      # upright -> lying within this time
        self.fall_confirm = float(self.cfg.get("fall_confirm_s", 3))    # and still lying this long
        # faces (unknown person)
        self.face_every = float(self.cfg.get("face_every_s", 2))
        self.min_face = int(self.cfg.get("min_face_px", 40))
        self.match = float(self.cfg.get("staff_match", 0.40))           # SFace cosine: same person above this
        self.unknown_below = float(self.cfg.get("unknown_below", 0.30)) # clearly nobody we know below this
        self.name_margin = float(self.cfg.get("name_margin", 0.06))    # best must beat the next person by this
        self.unknown_votes = int(self.cfg.get("unknown_votes", 3))
        self.staff_dir = Path(self.cfg.get("staff_dir") or os.environ.get("STAFF_DIR", "") or (Path(home).parent.parent / "staff"))
        self.staff = []                                   # [(staff id, name, feature)]
        self.staff_sig = None
        self.det = self.rec = None
        if self.on["unknown_person"]:
            fd, fr = base / "models/face/face_detection_yunet_2023mar.onnx", base / "models/face/face_recognition_sface_2021dec.onnx"
            if fd.exists() and fr.exists():
                self.det = cv2.FaceDetectorYN.create(str(fd), "", (320, 320), 0.8, 0.3, 50)
                self.rec = cv2.FaceRecognizerSF.create(str(fr), "")
            else:
                log.warning("[--]  unknown-person alerts off: face models missing")
                self.on["unknown_person"] = False
        # smoking / fire: an object detector trained for them (not configured = off)
        self.safety = None
        self.safety_every = float(self.cfg.get("safety_every_s", 4))
        self.safety_conf = float(self.cfg.get("safety_conf", 0.5))
        self.safety_hits = {"smoking": deque(maxlen=3), "fire": deque(maxlen=3)}
        self.safety_last = 0.0
        self.class_map = self.cfg.get("safety_classes") or {
            "fire": ["fire", "flame", "smoke"], "smoking": ["cigarette", "lit cigarette", "smoking", "smoke_cigarette"]}
        mp = self.cfg.get("safety_model")
        if (self.on["smoking"] or self.on["fire"]) and mp and (base / mp).exists():
            from ultralytics import YOLO
            self.safety = YOLO(str(base / mp))
            log.info("[ok]  smoking / fire detector loaded (%s)", ", ".join(self.safety.names.values()))
        elif self.on["smoking"] or self.on["fire"]:
            log.warning("[--]  smoking / fire alerts off: no alerts.safety_model in cabin.yaml")
            self.on["smoking"] = self.on["fire"] = False
        log.info("[ok]  notifications: %s", ", ".join(k for k in KINDS if self.on[k]) or "none")

    # ------------------------------------------------------------------ storage
    def _load_recent(self):
        for f in sorted(self.dir.glob("*.json"))[-200:]:
            try:
                self.recent.append(json.loads(f.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                pass
        cutoff = time.time() - 7 * 86400                  # keep a week on the PC; the cloud keeps the history
        for f in self.dir.glob("*.*"):
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
            except OSError:
                pass

    def emit(self, kind, frame, box=None, title="", detail="", key=None, cooldown=None, extra=None):
        now = time.time()
        k = key or kind
        cd = float(self.cfg.get("cooldown_s", 300)) if cooldown is None else cooldown
        with self.lock:
            if now - self.last.get(k, 0) < cd:
                return None
            self.last[k] = now
        aid = datetime.now().strftime("%Y%m%d-%H%M%S") + f"-{kind}-{secrets.token_hex(2)}"
        img = frame.copy()
        if box is not None:
            x1, y1, x2, y2 = [int(v) for v in box]
            cv2.rectangle(img, (x1, y1), (x2, y2), (40, 40, 230), 3)
        h, w = img.shape[:2]
        s = 640 / max(w, 1)
        img = cv2.resize(img, (640, int(h * s)))
        cv2.imwrite(str(self.dir / f"{aid}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 75])
        a = {"id": aid, "kind": kind, "camera": self.cam, "title": title, "detail": detail,
             "at": datetime.now().astimezone().isoformat(timespec="seconds"), "ts": now, "image": f"{aid}.jpg", **(extra or {})}
        tmp = self.dir / f"{aid}.json.tmp"
        tmp.write_text(json.dumps(a), encoding="utf-8")
        tmp.replace(self.dir / f"{aid}.json")
        with self.lock:
            self.recent.append(a)
        self.log.warning("NOTIFY %s: %s %s", kind, title, detail)
        return a

    def since(self, ts=0.0):
        with self.lock:
            return [a for a in self.recent if a["ts"] > ts]

    # ------------------------------------------------------------------ fall
    def fall_step(self, p, frame, now):
        if not self.on["fall"]:
            return
        st = p.__dict__.setdefault("_fall", {"upright": None, "box": None, "down": None, "dropped": False, "sent": False})
        h, w = frame.shape[:2]
        if p.posture in UPRIGHT:
            st["upright"], st["box"], st["down"], st["dropped"], st["sent"] = now, tuple(p.box), None, False, False
        elif p.posture == "lying":
            if FR.cut_off(p.box, (w, h)):                 # body cut off by the frame edge: cannot judge a fall
                return
            if st["down"] is None:
                st["down"] = now
            # a real fall moves the head down (not just a sideways-looking torso, e.g. slouching in a chair)
            st["dropped"] = st["dropped"] or FR.head_dropped(st["box"], p.box)
            quick = st["upright"] is not None and st["down"] - st["upright"] <= self.fall_window
            if quick and st["dropped"] and not st["sent"] and now - st["down"] >= self.fall_confirm:
                st["sent"] = True
                self.emit("fall", frame, p.box, f"Person fell down in {self.cam}",
                          f"Person {getattr(p, 'person_no', None) or p.id} has been on the floor for {int(now - st['down'])} s",
                          key=f"fall-{p.id}", cooldown=120)

    # ------------------------------------------------------------------ unknown person
    def _staff_refresh(self):
        idx = self.staff_dir / "index.json"
        try:
            sig = idx.stat().st_mtime
        except OSError:
            self.staff, self.staff_sig = [], None
            return
        if sig == self.staff_sig:
            return
        self.staff_sig, out = sig, []
        try:
            people = json.loads(idx.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for s in people:
            for ph in s.get("photos", []):
                img = cv2.imread(str(self.staff_dir / ph))
                f = self._feature(img, largest=True) if img is not None else None
                if f is not None:
                    out.append((s["id"], s["name"], f))
        self.staff = out
        self.log.info("staff faces loaded: %d photos of %d people", len(out), len({x[0] for x in out}))

    def _feature(self, img, largest=False):
        h, w = img.shape[:2]
        self.det.setInputSize((w, h))
        _, faces = self.det.detect(img)
        if faces is None or not len(faces):
            return None
        f = max(faces, key=lambda r: r[2] * r[3])
        if min(f[2], f[3]) < (20 if largest else self.min_face):
            return None
        return self.rec.feature(self.rec.alignCrop(img, f)).flatten()

    def face_step(self, p, frame, now):
        if not self.on["unknown_person"]:
            return
        if now - getattr(self, "_staff_checked", 0) > 30:
            self._staff_checked = now
            self._staff_refresh()
        if not self.staff:                               # nobody enrolled yet: everyone would be "unknown"
            return
        st = p.__dict__.setdefault("_face", {"t": 0.0, "low": 0, "name": None, "sent": False})
        if st["name"] or st["sent"] or now - st["t"] < self.face_every:
            return
        st["t"] = now
        x1, y1, x2, y2 = [int(v) for v in p.box]
        hh = y2 - y1
        crop = frame[max(0, y1 - hh // 10):max(0, y1) + max(1, hh // 2), max(0, x1):max(x1 + 1, x2)]
        if crop.size == 0:
            return
        f = self._feature(crop)
        if f is None:
            return
        per = {}                                            # best score per enrolled person
        for sid, name, g in self.staff:
            c = float(np.dot(f, g) / (np.linalg.norm(f) * np.linalg.norm(g) + 1e-9))
            if c > per.get(sid, (-1.0, None))[0]:
                per[sid] = (c, name)
        ranked = sorted(per.values(), reverse=True)
        best, who = ranked[0] if ranked else (-1.0, None)
        second = ranked[1][0] if len(ranked) > 1 else -1.0
        if best >= self.match:
            # some enrolled photos look alike (e.g. similar studio portraits): only name the person when the best
            # match clearly beats the next person; otherwise known staff, but no name yet (no unknown alert either)
            if best - second >= self.name_margin:
                st["name"] = who
                p.staff_name = who
                self.log.info("FACE  person %s -> %s (%.2f, next %.2f)", getattr(p, "person_no", None) or p.id, who, best, second)
        elif best < self.unknown_below:
            st["low"] += 1
            if st["low"] >= self.unknown_votes:
                st["sent"] = True
                self.emit("unknown_person", frame, p.box, f"Unknown person in {self.cam}",
                          "Face does not match any enrolled staff member", key=f"unknown-{p.id}", cooldown=600,
                          extra={"match": round(best, 2)})

    # ------------------------------------------------------------------ smoking / fire
    def safety_step(self, frame, people, now):
        if self.safety is None or now - self.safety_last < self.safety_every:
            return
        self.safety_last = now
        r = self.safety.predict(frame, imgsz=int(self.cfg.get("safety_imgsz", 640)), conf=self.safety_conf * 0.6, verbose=False)[0]
        found = {"smoking": None, "fire": None}
        for c, cf, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.cpu().numpy()):
            lab = self.safety.names[int(c)].lower()
            for kind, labels in self.class_map.items():
                if lab in labels and cf >= self.safety_conf and (found[kind] is None or cf > found[kind][0]):
                    found[kind] = (cf, b)
        for kind in ("smoking", "fire"):
            if not self.on[kind]:
                continue
            self.safety_hits[kind].append(found[kind] is not None)
            if found[kind] is not None and sum(self.safety_hits[kind]) >= 2:      # 2 of the last 3 checks
                cf, b = found[kind]
                title = f"Fire or smoke detected in {self.cam}" if kind == "fire" else f"Person detected smoking in {self.cam}"
                self.emit(kind, frame, b, title, f"confidence {cf:.0%}", cooldown=600 if kind == "smoking" else 120)
