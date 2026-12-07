"""Who is this person? One identity per real person per day, across exits and returns.

Evidence (no single cue is required):
  * body + clothing  - OpenCV Zoo person ReID (Youtu, Apache-2.0) + HSV clothing colours  (reid.py)
  * face             - YuNet detector (MIT) + SFace recogniser (Apache-2.0), only when a face is visible
  * gender estimate  - from Cabin Monitor's estimator; two confident, DIFFERENT estimates count against a match
  * place             - where the person was last seen. Office staff come back to the same desk: reappearing
                       on the same spot soon after vanishing is strong evidence; appearing far away a few
                       seconds after vanishing is evidence against.
Posture is not used: the same person sits, stands and leans.

Usage (per analysed frame, per tracked person):
    idm.observe(track_id, person_crop_bgr, now, gender={"label": "Male", "conf": 0.84})
    idm.person_no(track_id)   -> 3, or None while still collecting photos
    idm.track_lost(track_id, now)
"""
import json
import time
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from reid import ReID


class FaceID:
    def __init__(self, det_path, rec_path, min_px=36, min_score=0.8):
        self.det = cv2.FaceDetectorYN.create(str(det_path), "", (320, 320), min_score, 0.3, 5)
        self.rec = cv2.FaceRecognizerSF.create(str(rec_path), "")
        self.min_px = min_px

    def embed(self, crop):
        """Face embedding from a person crop (searches the upper half), or None."""
        if crop is None or crop.shape[0] < 60:
            return None
        top = crop[: max(40, int(crop.shape[0] * 0.5))]
        h, w = top.shape[:2]
        scale = 320 / max(h, w) if max(h, w) > 320 else 1.0
        img = cv2.resize(top, (int(w * scale), int(h * scale))) if scale != 1.0 else top
        self.det.setInputSize((img.shape[1], img.shape[0]))
        _, faces = self.det.detect(img)
        if faces is None or not len(faces):
            return None
        f = max(faces, key=lambda r: r[2] * r[3])
        if f[3] / scale < self.min_px:
            return None
        aligned = self.rec.alignCrop(img, f)
        e = self.rec.feature(aligned).ravel().astype(np.float32)
        return e / (np.linalg.norm(e) + 1e-9)


class IdentityManager:
    def __init__(self, base, store_dir, samples=4, wait_s=10.0, match=0.70, margin=0.05,
                 face_same=0.40, face_diff=0.20, gender_veto=0.8, active_s=2.0, min_age_s=8.0, min_crop_px=64,
                 lost_s=90.0, lost_match=0.62, log=None):
        base = Path(base)
        self.body = ReID(base / "models/reid/person_reid_youtu_2021nov.onnx", store_dir)  # features() only
        fd, fr = base / "models/face/face_detection_yunet_2023mar.onnx", base / "models/face/face_recognition_sface_2021dec.onnx"
        self.face = FaceID(fd, fr) if fd.exists() and fr.exists() else None
        self.store = Path(store_dir); self.store.mkdir(parents=True, exist_ok=True)
        self.samples, self.wait_s, self.match, self.margin = samples, wait_s, match, margin
        self.face_same, self.face_diff, self.gender_veto = face_same, face_diff, gender_veto
        self.active_s = active_s
        self.min_age_s, self.min_crop_px = min_age_s, min_crop_px      # no number for flicker tracks / tiny crops
        self.lost_s, self.lost_match = lost_s, lost_match              # just-lost person: accept a slightly lower score
        self.log = log
        self.tracks = {}      # track_id -> {"first","last","fetched","body":[],"face":[],"gender","no","score"}
        self.people = {}      # person_no -> {"body":[], "face":[], "gender":{label,conf}|None, "tracks": set()}
        self.day = datetime.now().strftime("%Y%m%d")
        self._load()

    # ---------------------------------------------------------------- per frame
    def observe(self, tid, crop, now=None, gender=None, every_s=1.5, refresh_s=30.0, box=None):
        """Call for every tracked person. Takes a photo sample at most every `every_s` seconds
        while identifying, then every `refresh_s` to keep the appearance up to date."""
        now = time.time() if now is None else now
        self._roll_day()
        st = self.tracks.setdefault(tid, {"first": now, "last": now, "fetched": 0.0, "body": [], "face": [],
                                          "gender": None, "no": None, "score": None, "pos0": None, "pos": None})
        st["last"] = now
        if box is not None:
            pos = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, max(1.0, box[3] - box[1]))
            st["pos"] = pos
            st["pos0"] = st["pos0"] or pos
            if st["no"] is not None:
                self.people[st["no"]]["pos"], self.people[st["no"]]["seen"] = pos, now
        if gender and gender.get("label") not in (None, "unknown", "unsure") and (gender.get("conf") or 0) >= 0.7:
            st["gender"] = gender
        interval = every_s if st["no"] is None else refresh_s
        if crop is not None and crop.shape[0] >= self.min_crop_px and now - st["fetched"] >= interval:
            st["fetched"] = now
            f = self.body.features(crop)
            if f is not None:
                st["body"].append(f)
            if self.face is not None:
                fe = self.face.embed(crop)
                if fe is not None:
                    st["face"].append(fe)
            if st["no"] is not None:                      # keep the person's gallery fresh
                self._add(st["no"], st, keep_last=True)
        if st["no"] is None and len(st["body"]) >= self.samples and now - st["first"] >= self.min_age_s:
            self._assign(tid, st)
        return st["no"]

    def person_no(self, tid):
        st = self.tracks.get(tid)
        return st["no"] if st else None

    def match_score(self, tid):
        st = self.tracks.get(tid)
        return st["score"] if st else None

    def track_lost(self, tid, now=None):
        st = self.tracks.pop(tid, None)
        if st and st["no"] is not None:
            self.people[st["no"]]["tracks"].discard(tid)
            self.people[st["no"]]["seen"] = st["last"]
            self._save()

    # ---------------------------------------------------------------- matching
    def similarity(self, st, no):
        """Combined score of a track against one known person (higher = more likely the same)."""
        p = self.people[no]
        sims = sorted((self.body.similarity(a, b) for a in st["body"] for b in p["body"]), reverse=True)
        score = float(np.median(sims[:3])) if sims else 0.0
        why = [f"body+clothes {score:.2f}"]
        if st["face"] and p["face"]:
            fc = max(float(a @ b) for a in st["face"] for b in p["face"])
            if fc >= self.face_same:
                score += 0.15; why.append(f"face match {fc:.2f}")
            elif fc < self.face_diff:
                score -= 0.25; why.append(f"face differs {fc:.2f}")
            else:
                why.append(f"face unclear {fc:.2f}")
        if p.get("pos") and st.get("pos0"):
            gap = st["first"] - p.get("seen", 0)
            (x0, y0, h0), (x1, y1, h1) = p["pos"], st["pos0"]
            d = ((x0 - x1) ** 2 + (y0 - y1) ** 2) ** 0.5 / max(h0, h1)       # distance in body heights
            if d < 0.5 and gap < 60:
                score += 0.15; why.append(f"same spot {gap:.0f}s after leaving it")
            elif d < 0.5 and gap < 900:
                score += 0.08; why.append("same spot as before")
            elif d > 2.5 and gap < 15:
                score -= 0.10; why.append("too far away for so short a gap")
        g1, g2 = st["gender"], p["gender"]
        if g1 and g2 and g1["label"] != g2["label"]:
            if min(g1["conf"], g2["conf"]) >= self.gender_veto:
                score = -1.0; why.append(f"gender clearly differs ({g1['label']} vs {g2['label']}): not the same person")
            else:
                score -= 0.25; why.append(f"gender may differ ({g1['label']} vs {g2['label']})")
        return score, why

    def _assign(self, tid, st):
        # a person visible RIGHT NOW on another track cannot also be this one. 'Right now' = seen in the last
        # active_s seconds - a track that merely has not been cleared yet (person left 20 s ago) does not block.
        now = st["last"]
        def visible(p):
            return any(now - self.tracks[t]["last"] <= self.active_s for t in p["tracks"] if t in self.tracks)
        cands = [(self.similarity(st, no), no) for no, p in self.people.items() if not visible(p) and p["body"]]
        cands.sort(key=lambda c: -c[0][0])
        best = cands[0] if cands else None
        second = cands[1][0][0] if len(cands) > 1 else -1
        lost_recently = best and now - self.people[best[1]].get("seen", 0) < self.lost_s
        accept = best and (
            (best[0][0] >= self.match and (best[0][0] - second >= self.margin or best[0][0] >= self.match + 0.06))
            or (lost_recently and best[0][0] >= self.lost_match and best[0][0] - second >= 0.02))
        if accept:
            no, score, why, back = best[1], best[0][0], best[0][1], True
        else:
            no = max(self.people, default=0) + 1
            score, why, back = (best[0][0], best[0][1], False) if best else (None, [], False)
            self.people[no] = {"body": [], "face": [], "gender": None, "tracks": set(), "pos": st.get("pos"), "seen": now}
        st["no"], st["score"] = no, (round(score, 3) if score is not None else None)
        for old_tid in [t for t in self.people[no]["tracks"] if t != tid]:
            self.tracks.pop(old_tid, None)                          # their earlier, stale track
        self.people[no]["tracks"] = {tid}
        self._add(no, st)
        if self.log:
            self.log.info("ID track %s -> Person %s (%s%s)", tid, no, "returned" if back else "new",
                          f", {'; '.join(why)}" if why else "")
        self._save()

    def _add(self, no, st, keep_last=False, max_body=12, max_face=8):
        p = self.people[no]
        new_b = st["body"][-1:] if keep_last else st["body"]
        new_f = st["face"][-1:] if keep_last else st["face"]
        p["body"] = (p["body"] + new_b)[:4] + (p["body"] + new_b)[4:][-(max_body - 4):]
        p["face"] = (p["face"] + new_f)[-max_face:]
        g, pg = st["gender"], p["gender"]
        if g and (pg is None or (g["label"] == pg["label"] and g["conf"] > pg["conf"])
                  or (g["label"] != pg["label"] and g["conf"] >= pg["conf"] + 0.1)):
            p["gender"] = g          # a single conflicting estimate does not flip a person's gender

    # ---------------------------------------------------------------- storage (one file per day, 7 days)
    def _file(self):
        return self.store / f"identities_{self.day}.json"

    def _roll_day(self):
        today = datetime.now().strftime("%Y%m%d")
        if today != self.day:
            self.day, self.people, self.tracks = today, {}, {}

    def _save(self):
        data = {str(no): {"gender": p["gender"], "pos": p.get("pos"), "seen": p.get("seen"), "body": [{"body": s["body"].tolist(), "col": s["col"].tolist()} for s in p["body"]],
                          "face": [f.tolist() for f in p["face"]]} for no, p in self.people.items()}
        tmp = self._file().with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        tmp.replace(self._file())

    def _load(self):
        f = self._file()
        if f.exists():
            try:
                for no, p in json.loads(f.read_text()).items():
                    self.people[int(no)] = {"gender": p["gender"], "tracks": set(), "pos": p.get("pos"), "seen": p.get("seen") or 0,
                                            "body": [{"body": np.array(s["body"], np.float32), "col": np.array(s["col"], np.float32)} for s in p["body"]],
                                            "face": [np.array(x, np.float32) for x in p["face"]]}
            except Exception:
                self.people = {}
        cutoff = time.time() - 7 * 86400
        for old in self.store.glob("identities_*.json"):
            if old.stat().st_mtime < cutoff:
                old.unlink()
