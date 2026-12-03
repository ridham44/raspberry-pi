"""Re-identification of people across exits/entries, without needing the face.

Each person photo -> two appearance features:
  * body embedding  - OpenCV Zoo person ReID (Youtu, Apache-2.0): clothes, body shape, carried items
  * clothing colour - HSV colour histograms of the upper and lower body
Similarity = 0.7 * body cosine + 0.3 * colour similarity.  Height/posture are NOT used (sitting vs standing).

The gallery holds today's people ("Person 1, 2, ...") and is saved to disk, so a restart keeps it.
"""
import json
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


class ReID:
    def __init__(self, model_path, store_dir, match=0.70, margin=0.05, max_samples=12, log=None):
        self.net = cv2.dnn.readNet(str(model_path))
        self.store = Path(store_dir)
        self.store.mkdir(parents=True, exist_ok=True)
        self.match, self.margin, self.max_samples = match, margin, max_samples
        self.log = log
        self.day = None
        self.people = {}          # person_no -> {"samples": [feat...], "sessions": [[in, out|None]], "inside": bool}
        self._load_today()

    # ---------------------------------------------------------------- features
    def features(self, img):
        """img: BGR person crop. Returns {"body": vec768, "col": vec} or None if too small."""
        if img is None or img.shape[0] < 60 or img.shape[1] < 25:
            return None
        x = cv2.resize(img, (128, 256))[:, :, ::-1].astype(np.float32) / 255
        x = (x - MEAN) / STD
        self.net.setInput(x.transpose(2, 0, 1)[None].astype(np.float32))
        b = self.net.forward().ravel().astype(np.float32)
        b /= (np.linalg.norm(b) + 1e-9)
        h = img.shape[0]
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        cols = []
        for y0, y1 in ((0.15, 0.55), (0.55, 0.95)):          # upper body, lower body (skip head)
            part = hsv[int(h * y0):int(h * y1), int(img.shape[1] * 0.15):int(img.shape[1] * 0.85)]
            hist = cv2.calcHist([part], [0, 1, 2], None, [12, 3, 3], [0, 180, 0, 256, 0, 256]).ravel()
            cols.append(hist / (hist.sum() + 1e-9))
        return {"body": b, "col": np.concatenate(cols).astype(np.float32)}

    @staticmethod
    def similarity(a, b):
        body = float(a["body"] @ b["body"])
        # histogram intersection per part, averaged (1 = same colours)
        n = len(a["col"]) // 2
        col = (np.minimum(a["col"][:n], b["col"][:n]).sum() + np.minimum(a["col"][n:], b["col"][n:]).sum()) / 2
        return 0.7 * body + 0.3 * float(col)

    def score(self, feats, person_no):
        """Best match between a few new samples and the stored samples of one person (median of top-3)."""
        sims = sorted((self.similarity(f, s) for f in feats for s in self.people[person_no]["samples"]), reverse=True)
        return float(np.median(sims[:3])) if sims else 0.0

    # ---------------------------------------------------------------- decisions
    def identify(self, feats, now=None, visible=(), lost_match=0.60):
        """feats: samples of a newly seen track; visible: person numbers whose track is in view right now.
        Returns (person_no, score or None, how) with how = "new" | "returned" | "continued".
        "continued": a person still marked inside whose track was just lost (hidden for a moment, or the
        tracker gave them a new id at a low frame rate) - same visit, same number."""
        self._roll_day()
        now = now or time.time()
        cands = sorted(((self.score(feats, no), no) for no, p in self.people.items()
                        if no not in visible and p["samples"]), reverse=True)
        if self.log:
            self.log.info("re-id scores: %s", ", ".join(f"P{no}{'*' if self.people[no]['inside'] else ''}={s:.2f}"
                                                         for s, no in cands[:4]) or "no candidates")
        if cands:
            s, no = cands[0]
            if self.people[no]["inside"] and s >= lost_match:  # lost track came back: keep the visit going
                for f in feats:
                    self.add_sample(no, f)
                return no, round(s, 3), "continued"
            # Accept the best match when it is clear of the runner-up, or strong on its own: two close candidates
            # are usually the same person stored twice, and calling them "new" again only makes more duplicates.
            if s >= self.match and (len(cands) == 1 or s - cands[1][0] >= self.margin or s >= self.match + 0.05):
                self._start(no, feats, now)
                return no, round(s, 3), "returned"
        no = max(self.people, default=0) + 1
        self.people[no] = {"samples": [], "sessions": [], "inside": False}
        self._start(no, feats, now)
        return no, (round(cands[0][0], 3) if cands else None), "new"

    def add_sample(self, no, feat):
        """Keep the appearance up to date while the person is in view (e.g. took off a jacket)."""
        p = self.people.get(no)
        if p is None or feat is None:
            return
        p["samples"].append(feat)
        if len(p["samples"]) > self.max_samples:      # keep the first 4 + the newest ones
            p["samples"] = p["samples"][:4] + p["samples"][-(self.max_samples - 4):]

    def leave(self, no, when):
        p = self.people.get(no)
        if p is None:
            return
        p["inside"] = False
        if p["sessions"] and p["sessions"][-1][1] is None:
            p["sessions"][-1][1] = when
        self._save()

    def close_all(self, when):
        for no in self.people:
            self.leave(no, when)

    def info(self, no, now):
        """For the dashboard card: entries, completed seconds today, sessions."""
        p = self.people.get(no, {"sessions": []})
        done = sum(o - i for i, o in p["sessions"] if o is not None)
        cur = next((i for i, o in reversed(p["sessions"]) if o is None), None)
        return {"person_no": no, "entries": len(p["sessions"]), "done_s": int(done),
                "session_in": cur, "total_s": int(done + (now - cur if cur else 0)),
                "sessions": [[datetime.fromtimestamp(i).strftime("%H:%M:%S"),
                              datetime.fromtimestamp(o).strftime("%H:%M:%S") if o else None]
                             for i, o in p["sessions"][-12:]]}

    # ---------------------------------------------------------------- internals
    def _start(self, no, feats, now):
        p = self.people[no]
        for f in feats:
            self.add_sample(no, f)
        p["inside"] = True
        p["sessions"].append([now, None])
        self._save()

    def _roll_day(self):
        today = datetime.now().strftime("%Y%m%d")
        if today != self.day:
            self.day, self.people = today, {}
            self._load_today()

    def _file(self):
        return self.store / f"reid_{self.day}.json"

    def _save(self):
        data = {str(no): {"sessions": p["sessions"], "inside": p["inside"],
                          "samples": [{"body": s["body"].tolist(), "col": s["col"].tolist()} for s in p["samples"]]}
                for no, p in self.people.items()}
        tmp = self._file().with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(self._file())

    def _load_today(self):
        self.day = datetime.now().strftime("%Y%m%d")
        f = self._file()
        if f.exists():
            try:
                for no, p in json.loads(f.read_text()).items():
                    self.people[int(no)] = {
                        "sessions": p["sessions"], "inside": p["inside"],
                        "samples": [{"body": np.array(s["body"], np.float32), "col": np.array(s["col"], np.float32)}
                                    for s in p["samples"]]}
            except Exception:
                self.people = {}
        cutoff = time.time() - 7 * 86400
        for old in self.store.glob("reid_*.json"):
            if old.stat().st_mtime < cutoff:
                old.unlink()
