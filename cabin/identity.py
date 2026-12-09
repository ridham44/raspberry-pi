"""Who is this person? One identity per real person per day, across exits and returns.

Evidence (no single cue is required):
  * body + clothing  - OpenCV Zoo person ReID (Youtu, Apache-2.0) + HSV clothing colours  (reid.py)
  * face             - YuNet detector (MIT) + SFace recogniser (Apache-2.0), only when a face is visible
  * gender estimate  - from Cabin Monitor's estimator; two confident, DIFFERENT estimates count against a match
  * place             - where the person was last seen. Office staff come back to the same desk: reappearing
                       on the same spot soon after vanishing is strong evidence; appearing far away a few
                       seconds after vanishing is evidence against.
Posture is not used: the same person sits, stands and leans.

Cameras on the same room share one list of people (shared_dir), so each person has ONE number in the room,
and numbers stay small (lowest free number, duplicates merged, capped at roster_max).

Usage (per analysed frame, per tracked person):
    idm.observe(track_id, person_crop_bgr, now, gender={"label": "Male", "conf": 0.84})
    idm.person_no(track_id)   -> 3, or None while still collecting photos
    idm.track_lost(track_id, now)
"""
import json
import os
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
    """Person numbers for one room. Several cameras on the same room share one list through `shared_dir`
    (each camera writes its own files and reads the others'), so a person seen by two cameras has ONE number.
    Desks seen by two cameras (`seats`) link the views: the same desk at the same moment is the same person.

    Numbers stay small: a new person gets the lowest free number, duplicates (one person split into two
    numbers, e.g. seen from two sides) are merged back into the lower number, and when the room's list is
    full (`roster_max`) a new track is given the closest existing person instead of a new number."""

    def __init__(self, base, store_dir, samples=4, wait_s=10.0, match=0.70, margin=0.05,
                 face_same=0.40, face_diff=0.20, gender_veto=0.8, active_s=2.0, min_age_s=8.0, min_crop_px=64,
                 lost_s=90.0, lost_match=0.62, log=None, shared_dir=None, cam="local", roster_max=15,
                 cross_match=0.64, merge_match=0.72, sync_s=5.0, merge_every_s=20.0, gallery_s=10.0, seats=None,
                 spot_match=None):
        base = Path(base)
        self.body = ReID(base / "models/reid/person_reid_youtu_2021nov.onnx", store_dir)  # features() only
        fd, fr = base / "models/face/face_detection_yunet_2023mar.onnx", base / "models/face/face_recognition_sface_2021dec.onnx"
        self.face = FaceID(fd, fr) if fd.exists() and fr.exists() else None
        self.store = Path(store_dir); self.store.mkdir(parents=True, exist_ok=True)
        self.dir = Path(shared_dir) if shared_dir else self.store
        self.dir.mkdir(parents=True, exist_ok=True)
        self.cam = str(cam)
        self.samples, self.wait_s, self.match, self.margin = samples, wait_s, match, margin
        self.face_same, self.face_diff, self.gender_veto = face_same, face_diff, gender_veto
        self.active_s = active_s
        self.min_age_s, self.min_crop_px = min_age_s, min_crop_px      # no number for flicker tracks / tiny crops
        self.lost_s, self.lost_match = lost_s, lost_match              # just-lost person: accept a slightly lower score
        self.roster_max, self.cross_match, self.merge_match = roster_max, cross_match, merge_match
        # back on the SAME SPOT within 60 s (track broke, e.g. sitting down / leaning in a floor circle seen from above):
        # accept a lower score - body+clothes looks very different sitting vs standing from a ceiling camera (9 Dec:
        # 15 numbers for ~6 people). None = off. The score includes the +0.15 same-spot bonus.
        self.spot_match = spot_match
        self.sync_s, self.merge_every_s = sync_s, merge_every_s
        # desks seen by several cameras of the room: {"radius": 0.5, "seats": [{"id": "D1", "ch08": [x, y], "ch11": [x, y]}]}
        # (x, y = box centre as a fraction of the picture). The same desk at the same moment = the same person.
        seats = seats or {}
        self.seat_r = float(seats.get("radius", 0.5))
        self.seats = {}
        for d in seats.get("seats", []):
            for cam, xy in d.items():
                if cam != "id" and isinstance(xy, (list, tuple)) and len(xy) == 2:
                    self.seats.setdefault(str(cam), []).append((str(d["id"]), float(xy[0]), float(xy[1])))
        self.log = log
        self.tracks = {}      # track_id -> {"first","last","fetched","body":[],"face":[],"gender","no","score","pos0","pos"}
        self.people = {}      # person_no -> see _person(); "peer" = what the room's OTHER cameras saw of this person
        self.apart = set()    # {a, b} pairs seen at the same moment by one camera: certainly two different people
        self.alias = {}       # merged number -> (kept number, merge time)
        self.day = datetime.now().strftime("%Y%m%d")
        self.gallery_s, self._dirty, self._gal_t = gallery_s, True, 0.0
        self._others, self._synced, self._merged = {}, 0.0, time.time()
        self._restore()
        self._pull()
        self._push(force_gallery=True)
        self._cleanup()

    @staticmethod
    def _person(created, seen=0.0):
        return {"body": [], "face": [], "gender": None, "tracks": set(), "pos": None, "seen": seen, "created": created,
                "seat": None, "peer": {"body": [], "face": [], "gender": None, "seen": 0.0, "seats": {}}}

    # ---------------------------------------------------------------- per frame
    def observe(self, tid, crop, now=None, gender=None, every_s=1.5, refresh_s=30.0, box=None, frame_wh=None):
        """Call for every tracked person. Takes a photo sample at most every `every_s` seconds
        while identifying, then every `refresh_s` to keep the appearance up to date."""
        now = time.time() if now is None else now
        self._roll_day()
        st = self.tracks.setdefault(tid, {"first": now, "last": now, "fetched": 0.0, "body": [], "face": [],
                                          "gender": None, "no": None, "score": None, "pos0": None, "pos": None, "seat": None})
        st["last"] = now
        if box is not None:
            pos = (float(box[0] + box[2]) / 2, float(box[1] + box[3]) / 2, max(1.0, float(box[3] - box[1])))  # plain floats: saved as JSON
            st["pos"] = pos
            st["pos0"] = st["pos0"] or pos
            if frame_wh:
                st["seat"] = self._seat(pos, frame_wh)
        if st["no"] is not None and st["no"] in self.people:
            p = self.people[st["no"]]
            p["seen"] = now
            if st["pos"]:
                p["pos"] = st["pos"]
            p["seat"] = st["seat"]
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
            if st["no"] is not None and st["no"] in self.people:      # keep the person's gallery fresh
                self._add(st["no"], st, keep_last=True)
        if st["no"] is None and len(st["body"]) >= self.samples and now - st["first"] >= self.min_age_s:
            self._assign(tid, st)
        elif now - self._synced >= self.sync_s:
            self._sync(now)
        return st["no"]

    def person_no(self, tid):
        st = self.tracks.get(tid)
        return st["no"] if st else None

    def match_score(self, tid):
        st = self.tracks.get(tid)
        return st["score"] if st else None

    def track_lost(self, tid, now=None):
        st = self.tracks.pop(tid, None)
        if st and st["no"] is not None and st["no"] in self.people:
            self.people[st["no"]]["tracks"].discard(tid)
            self.people[st["no"]]["seen"] = st["last"]

    # ---------------------------------------------------------------- matching
    def _visible_here(self, no, now):
        """On one of THIS camera's tracks right now (then a new track here cannot be the same person)."""
        return any(now - self.tracks[t]["last"] <= self.active_s for t in self.people[no]["tracks"] if t in self.tracks)

    def similarity(self, st, no):
        """Combined score of a track against one known person (higher = more likely the same)."""
        p = self.people[no]
        gallery = p["body"] + p["peer"]["body"]
        sims = sorted((self.body.similarity(a, b) for a in st["body"] for b in gallery), reverse=True)
        score = float(np.median(sims[:3])) if sims else 0.0
        why = [f"body+clothes {score:.2f}"]
        faces = p["face"] + p["peer"]["face"]
        if st["face"] and faces:
            fc = max(float(a @ b) for a in st["face"] for b in faces)
            if fc >= self.face_same:
                score += 0.15; why.append(f"face match {fc:.2f}")
            elif fc < self.face_diff:
                score -= 0.25; why.append(f"face differs {fc:.2f}")
            else:
                why.append(f"face unclear {fc:.2f}")
        if p.get("pos") and st.get("pos0") and p["body"]:         # place: only this camera's own picture positions
            gap = st["first"] - p.get("seen", 0)
            (x0, y0, h0), (x1, y1, h1) = p["pos"], st["pos0"]
            d = ((x0 - x1) ** 2 + (y0 - y1) ** 2) ** 0.5 / max(h0, h1)       # distance in body heights
            if d < 0.5 and gap < 60:
                score += 0.15; why.append(f"same spot {gap:.0f}s after leaving it")
            elif d < 0.5 and gap < 900:
                score += 0.08; why.append("same spot as before")
            elif d > 2.5 and gap < 15:
                score -= 0.10; why.append("too far away for so short a gap")
        if st.get("seat"):                                        # where the room's other camera sees this person
            other = [d for d, (seat, seen) in p["peer"]["seats"].items() if seat and st["last"] - seen < max(10.0, 3 * self.sync_s)]
            if any(p["peer"]["seats"][d][0] == st["seat"] for d in other):
                score += 0.35; why.append(f"same desk ({st['seat']}) on the other camera")
            elif other:
                score -= 0.15; why.append("at another desk on the other camera")
        g1, g2 = st["gender"], self._gender(p)
        if g1 and g2 and g1["label"] != g2["label"]:
            if min(g1["conf"], g2["conf"]) >= self.gender_veto:
                score = -1.0; why.append(f"gender clearly differs ({g1['label']} vs {g2['label']}): not the same person")
            else:
                score -= 0.25; why.append(f"gender may differ ({g1['label']} vs {g2['label']})")
        return score, why

    @staticmethod
    def _gender(p):
        gs = [g for g in (p["gender"], p["peer"]["gender"]) if g]
        return max(gs, key=lambda g: g["conf"]) if gs else None

    def _assign(self, tid, st):
        now = st["last"]
        with self._lock():
            self._pull()                                           # what the other camera(s) know right now
            cands = [(self.similarity(st, no), no) for no, p in self.people.items()
                     if not self._visible_here(no, now) and (p["body"] or p["peer"]["body"])]
            cands.sort(key=lambda c: -c[0][0])
            best = cands[0] if cands else None
            second = cands[1][0][0] if len(cands) > 1 else -1
            s = best[0][0] if best else -1
            bp = self.people[best[1]] if best else None
            lost_recently = best and now - bp.get("seen", 0) < self.lost_s
            in_other_view = best and now - bp["peer"]["seen"] < max(10.0, 3 * self.sync_s)     # seen by the room's other camera now
            accept, how = False, ""
            if best and s >= self.match and (s - second >= self.margin or s >= self.match + 0.06):
                accept, how = True, "returned"
            elif lost_recently and s >= self.lost_match and s - second >= 0.02:
                accept, how = True, "returned"
            elif (self.spot_match is not None and best and s >= self.spot_match and s - second >= 0.05
                  and any("after leaving it" in w for w in best[0][1])):
                accept, how = True, "returned (same spot)"
            elif in_other_view and s >= self.cross_match and s - second >= 0.03:
                accept, how = True, "same person as on the other camera"
            elif best and s >= 0.55 and any("same desk" in w for w in best[0][1]):
                accept, how = True, "same desk as on the other camera"
            elif best and s > -1 and len(self.people) >= self.roster_max:
                accept, how = True, f"room list full ({self.roster_max}), closest match"
            if accept:
                no, score, why = best[1], s, best[0][1]
            else:
                no = self._free_no()
                score, why, how = (s, best[0][1], "new") if best else (None, [], "new")
                self.people[no] = self._person(now, now)
            st["no"], st["score"] = no, (round(score, 3) if score is not None else None)
            for old_tid in [t for t in self.people[no]["tracks"] if t != tid]:
                self.tracks.pop(old_tid, None)                      # their earlier, stale track on this camera
            self.people[no]["tracks"] = {tid}
            self.people[no]["seen"] = now
            if st.get("pos"):
                self.people[no]["pos"] = st["pos"]
            self.people[no]["seat"] = st.get("seat")
            self._add(no, st)
            self._note_together(now)
            self._dirty = True
            self._push(force_gallery=True)                     # the new number is visible to the other cameras now
        self._synced = now
        if self.log:
            self.log.info("ID track %s -> Person %s (%s%s)", tid, no, how, f", {'; '.join(why)}" if why else "")

    def _seat(self, pos, frame_wh):
        """Desk (from the room's desk table) a person's box centre is on, or None. Needs a clear nearest desk."""
        desks = self.seats.get(self.cam)
        if not desks:
            return None
        w, h = frame_wh
        x, y, bh = pos[0] / w, pos[1] / h, max(pos[2] / h, 0.02)
        d = sorted((((x - dx) ** 2 + (y - dy) ** 2) ** 0.5 / bh, k) for k, dx, dy in desks)
        if d[0][0] <= self.seat_r and (len(d) == 1 or d[1][0] >= 1.4 * d[0][0]):
            return d[0][1]
        return None

    def _live_seats(self, p, now, within=10.0):
        """{camera: desk} where this person is seen right now."""
        out = {}
        if p.get("seat") and now - p.get("seen", 0) < within:
            out[self.cam] = p["seat"]
        for cam, (seat, seen) in p["peer"].get("seats", {}).items():
            if seat and now - seen < within + self.sync_s:
                out[cam] = seat
        return out

    def _free_no(self):
        taken = set(self.people) | set(self.alias)
        for o in self._others.values():
            taken |= set(o["people"])
        n = 1
        while n in taken:
            n += 1
        return n

    def _add(self, no, st, keep_last=False, max_body=12, max_face=8):
        p = self.people[no]
        new_b = st["body"][-1:] if keep_last else st["body"]
        new_f = st["face"][-1:] if keep_last else st["face"]
        p["body"] = self._cap(p["body"] + new_b, max_body)
        p["face"] = (p["face"] + new_f)[-max_face:]
        p["gender"] = self._better_gender(p["gender"], st["gender"])
        self._dirty = True

    @staticmethod
    def _cap(samples, n):
        return samples[:4] + samples[4:][-(n - 4):]          # keep the first 4 (first look) + the most recent

    @staticmethod
    def _better_gender(pg, g):
        if g and (pg is None or (g["label"] == pg["label"] and g["conf"] > pg["conf"])
                  or (g["label"] != pg["label"] and g["conf"] >= pg["conf"] + 0.1)):
            return g          # a single conflicting estimate does not flip a person's gender
        return pg

    # ---------------------------------------------------------------- one list per room, shared by its cameras
    def _note_together(self, now):
        here = sorted(no for no in self.people if self._visible_here(no, now))
        for i, a in enumerate(here):
            for b in here[i + 1:]:
                if frozenset((a, b)) not in self.apart:
                    self.apart.add(frozenset((a, b)))
                    self._dirty = True

    def _sync(self, now):
        self._synced = now
        try:
            self._pull()
            self._note_together(now)
            if now - self._merged >= self.merge_every_s:
                self._merged = now
                self._merge_duplicates(now)
            self._push()
        except Exception as e:                                   # never let bookkeeping stop the camera
            if self.log:
                self.log.warning("identity sync failed: %s", e)

    def _merge_duplicates(self, now):
        """One real person with two numbers (split track, or seen from both sides): merge into the lower number.
        Never merges two numbers that one camera saw at the same moment."""
        for a in sorted(self.people):
            for b in sorted(self.people):
                if b <= a or a not in self.people or b not in self.people or frozenset((a, b)) in self.apart:
                    continue
                pa, pb = self.people[a], self.people[b]
                sa, sb = self._live_seats(pa, now), self._live_seats(pb, now)
                if len(sa) == 1 and len(sb) == 1 and set(sa) != set(sb) and set(sa.values()) == set(sb.values()):
                    x, y = self._gender(pa), self._gender(pb)
                    if not (x and y and x["label"] != y["label"] and min(x["conf"], y["conf"]) >= self.gender_veto):
                        self.alias[b] = (a, now)
                        self._merge_local(b, a)
                        if self.log:
                            self.log.info("ID Person %s merged into Person %s (same desk %s seen by two cameras)",
                                          b, a, next(iter(sa.values())))
                        continue
                ga, gb = pa["body"] + pa["peer"]["body"], pb["body"] + pb["peer"]["body"]
                if len(ga) < 2 or len(gb) < 2:
                    continue
                x, y = self._gender(pa), self._gender(pb)
                if x and y and x["label"] != y["label"] and min(x["conf"], y["conf"]) >= self.gender_veto:
                    continue
                sims = sorted((self.body.similarity(u, v) for u in ga for v in gb), reverse=True)
                s = float(np.median(sims[:3]))
                if s >= self.merge_match:
                    self.alias[b] = (a, now)
                    self._merge_local(b, a)
                    if self.log:
                        self.log.info("ID Person %s merged into Person %s (same person, body+clothes %.2f)", b, a, s)

    def _merge_local(self, src, dst):
        ps = self.people.pop(src, None)
        if ps is None:
            return
        self._dirty = True
        pd = self.people.setdefault(dst, self._person(ps["created"]))
        pd["body"] = self._cap(pd["body"] + ps["body"], 12)
        pd["face"] = (pd["face"] + ps["face"])[-8:]
        pd["gender"] = self._better_gender(pd["gender"], ps["gender"])
        if ps["seen"] > pd["seen"]:
            pd["seen"], pd["pos"], pd["seat"] = ps["seen"], ps["pos"], ps.get("seat")
        for t in ps["tracks"]:
            if t in self.tracks:
                self.tracks[t]["no"] = dst
        pd["tracks"] |= ps["tracks"]
        self.apart = {frozenset(dst if n == src else n for n in pr) for pr in self.apart}
        self.apart = {pr for pr in self.apart if len(pr) == 2}

    # ---------------------------------------------------------------- storage: each camera writes ONLY its own files
    # <day>_<cam>_gallery.json  numbers, appearance samples, merges ("alias"), pairs seen together ("apart");
    #                           rewritten only when it changes (at most every gallery_s)
    # <day>_<cam>_live.json     who is where right now (last seen, desk, position): small, every sync
    # The other cameras' files are read; a lock is held only while a new number is handed out.
    def _path(self, cam, kind):
        return self.dir / f"{self.day}_{cam}_{kind}.json"

    def _lock(self, timeout=3.0, stale=15.0):
        mgr = self

        class _L:
            def __enter__(self):
                path = mgr.dir / ".lock"
                t0 = time.time()
                while True:
                    try:
                        self.fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                        self.path = path
                        return self
                    except FileExistsError:
                        try:
                            if time.time() - path.stat().st_mtime > stale:
                                path.unlink()                    # left behind by a crashed process
                                continue
                        except OSError:
                            pass
                        if time.time() - t0 > timeout:
                            self.fd = None                       # carry on without the lock rather than freeze
                            return self
                        time.sleep(0.02)

            def __exit__(self, *exc):
                if self.fd is not None:
                    os.close(self.fd)
                    try:
                        self.path.unlink()
                    except OSError:
                        pass
        return _L()

    @staticmethod
    def _enc(samples):
        return [{"body": np.round(s["body"], 4).tolist(), "col": np.round(s["col"], 4).tolist()} for s in samples]

    @staticmethod
    def _dec(samples):
        return [{"body": np.array(s["body"], np.float32), "col": np.array(s["col"], np.float32)} for s in samples]

    @staticmethod
    def _read(path):
        for _ in range(3):                                       # the writer may be replacing it right now
            try:
                return json.loads(path.read_text())
            except FileNotFoundError:
                return None
            except (OSError, ValueError):
                time.sleep(0.05)
        return None

    @staticmethod
    def _write(path, data):
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data))
        for _ in range(5):
            try:
                tmp.replace(path)
                return
            except OSError:                                      # Windows: a reader has it open for a moment
                time.sleep(0.05)

    def _load_others(self):
        """Other cameras' galleries (decoded only when the file changed) and live files (every time)."""
        for f in self.dir.glob(f"{self.day}_*_gallery.json"):
            cam = f.name[len(self.day) + 1:-len("_gallery.json")]
            if cam == self.cam:
                continue
            o = self._others.setdefault(cam, {"mtime": None, "people": {}, "alias": {}, "apart": [], "live": {}})
            try:
                m = f.stat().st_mtime
            except OSError:
                continue
            if m != o["mtime"]:
                g = self._read(f)
                if g:
                    o["mtime"] = m
                    o["people"] = {int(k): {"created": e.get("created", 0), "body": self._dec(e.get("body", [])),
                                            "face": [np.array(x, np.float32) for x in e.get("face", [])],
                                            "gender": e.get("gender")} for k, e in g.get("people", {}).items()}
                    o["alias"], o["apart"] = g.get("alias", {}), g.get("apart", [])
            lv = self._read(self._path(cam, "live")) or {}
            o["live"] = lv.get("people", {})

    def _pull(self):
        """Merge in what the room's other cameras know: their numbers become people here, with "peer" data."""
        self._load_others()
        now = time.time()
        for o in self._others.values():
            for k, (new, at) in o["alias"].items():
                if int(k) not in self.alias:
                    self.alias[int(k)] = (int(new), at)
            self.apart |= {frozenset(map(int, pr)) for pr in o["apart"] if len(pr) == 2}
        self.alias = {k: v for k, v in self.alias.items() if now - v[1] < 900}
        for old, (new, at) in sorted(self.alias.items()):    # a merge made by another camera: follow it
            p = self.people.get(old)
            if p is not None and p["created"] <= at:
                while new in self.alias and self.alias[new][0] != new:
                    new = self.alias[new][0]
                self._merge_local(old, new)
        peers = {}
        for cam, o in self._others.items():
            for no, e in o["people"].items():
                if no in self.alias and e["created"] <= self.alias[no][1]:
                    continue                                     # merged away; that camera has not caught up yet
                pe = peers.setdefault(no, {"body": [], "face": [], "gender": None, "seen": 0.0, "seats": {}, "created": e["created"]})
                pe["body"] += e["body"]
                pe["face"] += e["face"]
                pe["gender"] = self._better_gender(pe["gender"], e["gender"])
                lv = o["live"].get(str(no)) or {}
                seen = lv.get("seen") or 0.0
                pe["seen"] = max(pe["seen"], seen)
                pe["seats"][cam] = (lv.get("seat"), seen)
        for no, pe in peers.items():
            p = self.people.get(no)
            if p is None:
                p = self.people[no] = self._person(pe["created"])
            p["peer"] = {k: v for k, v in pe.items() if k != "created"}
        for no in list(self.people):
            if no not in peers:
                self.people[no]["peer"] = {"body": [], "face": [], "gender": None, "seen": 0.0, "seats": {}}
                if not self.people[no]["body"] and not self.people[no]["tracks"]:
                    del self.people[no]                          # the other camera dropped it (merged)

    def _push(self, force_gallery=False):
        now = time.time()
        mine = {no: p for no, p in self.people.items() if p["body"]}
        self._write(self._path(self.cam, "live"), {"t": now, "people": {
            str(no): {"seen": p["seen"], "seat": p.get("seat"), "pos": p["pos"]} for no, p in mine.items()}})
        if self._dirty and (force_gallery or now - self._gal_t >= self.gallery_s):
            self._write(self._path(self.cam, "gallery"), {
                "people": {str(no): {"created": p["created"], "body": self._enc(p["body"]),
                                     "face": [np.round(x, 4).tolist() for x in p["face"]], "gender": p["gender"]}
                           for no, p in mine.items()},
                "alias": {str(k): [v[0], v[1]] for k, v in self.alias.items()},
                "apart": [sorted(pr) for pr in self.apart]})
            self._dirty, self._gal_t = False, now

    def _restore(self):
        """After a restart: this camera's own people come back from its files."""
        g = self._read(self._path(self.cam, "gallery")) or {}
        lv = (self._read(self._path(self.cam, "live")) or {}).get("people", {})
        for k, e in g.get("people", {}).items():
            p = self.people[int(k)] = self._person(e.get("created", 0))
            p["body"], p["face"] = self._dec(e.get("body", [])), [np.array(x, np.float32) for x in e.get("face", [])]
            p["gender"] = e.get("gender")
            l = lv.get(k) or {}
            p["seen"], p["pos"] = l.get("seen") or 0.0, l.get("pos")
        self.alias = {int(k): (int(v[0]), v[1]) for k, v in g.get("alias", {}).items()}
        self.apart = {frozenset(map(int, pr)) for pr in g.get("apart", []) if len(pr) == 2}

    def _roll_day(self):
        today = datetime.now().strftime("%Y%m%d")
        if today != self.day:
            self.day, self.people, self.tracks, self.apart, self.alias, self._others = today, {}, {}, set(), {}, {}

    def _save(self):                                            # kept for callers/tests: write now
        self._dirty = True
        self._push(force_gallery=True)

    def _cleanup(self):
        cutoff = time.time() - 7 * 86400
        for d in {self.store, self.dir}:
            for old in list(d.glob("identities_*.json")) + list(d.glob("*_gallery.json")) + list(d.glob("*_live.json")):
                try:
                    if old.stat().st_mtime < cutoff:
                        old.unlink()
                except OSError:
                    pass
