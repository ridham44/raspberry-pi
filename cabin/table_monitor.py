"""Smart Table Monitoring & Scene Analysis.

Pure logic: it receives detections (objects + people with pose keypoints) and the camera frame,
and decides a stable state per table. No model is loaded here, so the same code runs inside
Cabin Monitor on the Pi and in the replay tester on a laptop.

States:
  EMPTY_TABLE, FOOD_PRESENT_NO_PERSON, PERSON_PRESENT_NO_FOOD, PERSON_AND_FOOD_PRESENT,
  TABLE_OCCUPIED_NO_FOOD, SCENE_UNCERTAIN
"""
import math
import time
from pathlib import Path
from collections import deque
from datetime import datetime

import cv2
import numpy as np

STATES = ("EMPTY_TABLE", "FOOD_PRESENT_NO_PERSON", "PERSON_PRESENT_NO_FOOD", "PERSON_AND_FOOD_PRESENT",
          "TABLE_OCCUPIED_NO_FOOD", "SCENE_UNCERTAIN")
LABELS = {"EMPTY_TABLE": "EMPTY TABLE", "FOOD_PRESENT_NO_PERSON": "FOOD PRESENT — NO PERSON",
          "PERSON_PRESENT_NO_FOOD": "PERSON PRESENT — NO FOOD", "PERSON_AND_FOOD_PRESENT": "PERSON AND FOOD PRESENT",
          "TABLE_OCCUPIED_NO_FOOD": "ITEMS ON TABLE — NO FOOD", "SCENE_UNCERTAIN": "SCENE UNCERTAIN"}

# COCO food items (YOLO11n). Open-vocabulary names (YOLOE prompts) can be added in the config.
DEFAULT_FOOD = ["banana", "apple", "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake",
                "food", "snack", "plate of food", "biscuit", "cracker", "cookie", "sweet", "samosa", "fruit",
                "roti", "rice"]
# Present with meals but NOT food by themselves (an empty plate / cup is not food)
DEFAULT_FOOD_RELATED = ["bowl", "cup", "bottle", "wine glass", "fork", "knife", "spoon", "plate", "food container",
                        "tiffin box", "lunch box"]
DEFAULT_IGNORE = ["person", "dining table", "chair", "couch", "bench", "potted plant", "tv", "bed", "toilet",
                  "refrigerator", "oven", "sink", "microwave"]

DEFAULTS = {
    "food_conf": 0.35,             # min confidence for a food detection
    "object_conf": 0.35,           # min confidence for other objects on the table
    "interaction_margin": 0.35,    # interaction area = table zone grown by this fraction (around the table)
    "count_standing_near": False,  # standing next to the table without touching it = not "at the table"
    "confirm_s": 3.0,              # evidence must hold this long before a signal turns ON
    "clear_s": 6.0,                # ...and be absent this long before it turns OFF (bridges missed frames)
    "on_ratio": 0.6,               # share of updates in the confirm window that must show the evidence
    "min_samples": 3,              # at least this many updates before deciding
    "transition_s": 1.5,           # a new table state must persist this long before it becomes active
    "person_clear_s": 4.0,         # a person must be gone this long before 'person left' (food/objects keep clear_s)
    "min_visibility": 0.5,         # below this the scene is uncertain
    "max_occlusion": 0.6,          # share of the table covered by people boxes that makes it uncertain
    "dark_level": 35,              # mean grey level below this = too dark
    "flat_std": 10,                # grey std below this = camera blocked / covered
    "blur_var": 15,                # Laplacian variance below this = too blurry
    "change_frac": 0.10,           # share of table pixels different from the empty reference = "something there"
    "stale_s": 8.0,                # no detection update for this long = uncertain (analysis stalled)
    "eat_finish_s": 300.0,         # no eating action for this long = meal finished (finish time = last bite)
    "eating_needs_food": True,     # hand-to-mouth alone counts as eating only while food is on the table
    "plate_food_diff": 0.20,       # plate centre this much more 'colourful' than its rim = food on the plate
    "plate_labels": ["plate", "paper plate", "bowl"],
    "min_body_points": 3,          # a 'person' counts at the table only if >= N of nose/shoulders/hips are clearly seen
    "max_zone_cover": 0.7,         # a non-food 'object' covering most of the table is the table surface (woven stool -> 'keyboard')
    "class_conf": {"laptop": 0.6, "keyboard": 0.6, "fruit": 0.3},
    # only these count as 'other objects' on a table (the woven stool top was read as dog / cat / frisbee)
    "table_objects": ["laptop", "cell phone", "book", "keyboard", "mouse", "remote", "scissors", "cup", "bottle",
                      "wine glass", "fork", "knife", "spoon", "bowl", "plate", "backpack", "handbag", "clock", "vase",
                      "toothbrush", "teddy bear", "tv", "food container", "tiffin box", "lunch box"],
    "eating_makes_food": True,     # someone eating at the table + a plate/bowl on it = food present
    "seat_grace_s": 12.0,
    "near_dwell_s": 15.0,          # standing/leaning right at the table this long counts as 'at the table' (passers-by leave sooner)          # gaps shorter than this do not end a sitting (missed detections)  # stricter minimums (woven stool looked like a laptop/keyboard)
}


def _now():
    return time.time()


# ---------------------------------------------------------------- geometry
def poly_px(poly, w, h):
    return np.array([[x * w, y * h] for x, y in poly], np.float32)


def grow(poly, f):
    """Scale a polygon around its centroid (f=0.3 -> 30 % bigger)."""
    p = np.asarray(poly, np.float32)
    c = p.mean(0)
    return (c + (p - c) * (1 + f)).tolist()


def inside(pt, poly):
    return cv2.pointPolygonTest(poly, (float(pt[0]), float(pt[1])), False) >= 0


def box_poly_overlap(box, poly, w, h):
    """Share of the polygon area covered by the box (rasterised at low resolution, fast)."""
    s = 0.25
    W, H = max(2, int(w * s)), max(2, int(h * s))
    m_poly = np.zeros((H, W), np.uint8)
    cv2.fillPoly(m_poly, [np.int32(poly * s)], 1)
    area = int(m_poly.sum())
    if area == 0:
        return 0.0
    m_box = np.zeros_like(m_poly)
    x1, y1, x2, y2 = [int(v * s) for v in box]
    m_box[max(0, y1):max(0, y2), max(0, x1):max(0, x2)] = 1
    return float((m_poly & m_box).sum()) / area


# ---------------------------------------------------------------- smoothing
class Signal:
    """Boolean evidence with hysteresis: ON after consistent evidence, OFF only after a longer absence.
    One missed or one false frame never flips it."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.hist = deque()          # (t, bool, strength)
        self.on = False
        self.since = None
        self.last_true = 0.0

    def update(self, ev, t, strength=1.0):
        c = self.cfg
        self.hist.append((t, bool(ev), strength if ev else 0.0))
        horizon = max(c["confirm_s"], c["clear_s"]) * 2
        while self.hist and t - self.hist[0][0] > horizon:
            self.hist.popleft()
        if ev:
            self.last_true = t
        win = self._window(t)
        if not self.on:
            span = t - win[0][0] if win else 0
            ratio = sum(h[1] for h in win) / len(win) if win else 0
            if len(win) >= c["min_samples"] and span >= c["confirm_s"] * 0.7 and ratio >= c["on_ratio"]:
                self.on, self.since = True, t
        elif t - self.last_true >= c["clear_s"]:
            self.on, self.since = False, t
        return self.on

    def _window(self, t):
        """Updates within confirm_s - or, when the Pi analyses slowly (several seconds per frame),
        at least the last min_samples updates, so a state can still be confirmed."""
        win = [h for h in self.hist if t - h[0] <= self.cfg["confirm_s"]]
        if len(win) < self.cfg["min_samples"]:
            win = list(self.hist)[-self.cfg["min_samples"]:]
        return win

    def certainty(self, t):
        """How consistent the recent evidence is with the current value (0..1)."""
        win = self._window(t)
        if not win:
            return 0.0
        r = sum(h[1] for h in win) / len(win)
        return r if self.on else 1 - r

    def strength(self, t):
        win = [h[2] for h in self.hist if t - h[0] <= self.cfg["confirm_s"] and h[1]]
        return float(np.mean(win)) if win else 0.0


# ---------------------------------------------------------------- visibility
def body_mask(people, w, h, s=0.25):
    """Low-resolution mask of the people's actual bodies (torso + limbs from pose points), not their boxes.
    A person sitting BEHIND a table has a box that covers it, but their body does not."""
    W, H = max(2, int(w * s)), max(2, int(h * s))
    m = np.zeros((H, W), np.uint8)
    limbs = [(5, 7), (7, 9), (6, 8), (8, 10), (11, 13), (13, 15), (12, 14), (14, 16), (5, 6), (11, 12), (5, 11), (6, 12)]
    for p in people:
        k, kc = p.get("kps"), p.get("kconf")
        x1, y1, x2, y2 = p["box"]
        if k is None or kc is None or sum(c >= 0.3 for c in kc) < 5:
            # no pose: assume the body is the middle 60 % of the box
            cx, bw = (x1 + x2) / 2, (x2 - x1) * 0.3
            cv2.rectangle(m, (int((cx - bw) * s), int(y1 * s)), (int((cx + bw) * s), int(y2 * s)), 1, -1)
            continue
        ok = lambda i: kc[i] >= 0.3
        sw = np.linalg.norm(k[5] - k[6]) if ok(5) and ok(6) else (x2 - x1) * 0.4
        th = max(2, int(sw * 0.35 * s))
        torso = [k[i] for i in (5, 6, 12, 11) if ok(i)]
        if len(torso) >= 3:
            cv2.fillPoly(m, [np.int32(np.array(torso) * s)], 1)
        for a, b in limbs:
            if ok(a) and ok(b):
                cv2.line(m, tuple(int(v * s) for v in k[a]), tuple(int(v * s) for v in k[b]), 1, th)
        if ok(0):
            cv2.circle(m, tuple(int(v * s) for v in k[0]), max(2, int(sw * 0.45 * s)), 1, -1)
    return m, s


def visibility(frame, poly, cfg, ref=None, people=()):
    """Is the table area clearly visible? Returns (score 0..1, reasons, change_frac)."""
    h, w = frame.shape[:2]
    x, y, bw, bh = cv2.boundingRect(np.int32(poly))
    x, y = max(0, x), max(0, y)
    roi = frame[y:y + bh, x:x + bw]
    if roi.size == 0:
        return 0.0, ["table zone outside the image"], 0.0
    mask = np.zeros(roi.shape[:2], np.uint8)
    cv2.fillPoly(mask, [np.int32(poly - [x, y])], 255)
    grey = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    vals = grey[mask > 0]
    reasons, score = [], 1.0
    mean, std = float(vals.mean()), float(vals.std())
    if mean < cfg["dark_level"]:
        reasons.append(f"too dark (level {mean:.0f})"); score = min(score, mean / cfg["dark_level"] * 0.5)
    if std < cfg["flat_std"]:
        reasons.append(f"camera blocked or covered (contrast {std:.1f})"); score = min(score, 0.2)
    lap = float(cv2.Laplacian(grey, cv2.CV_64F)[mask > 0].var())
    if lap < cfg["blur_var"]:
        reasons.append(f"blurry (sharpness {lap:.0f})"); score = min(score, 0.4)
    occ = 0.0
    if people:
        bm, s = body_mask(people, w, h)
        zm = np.zeros_like(bm)
        cv2.fillPoly(zm, [np.int32(poly * s)], 1)
        occ = float((bm & zm).sum()) / max(1, int(zm.sum()))
    if occ > cfg["max_occlusion"]:
        reasons.append(f"table {occ:.0%} hidden by a person"); score = min(score, 1 - occ)
    change = 0.0
    if ref is not None and ref.shape == grey.shape:
        g1 = cv2.GaussianBlur(grey, (7, 7), 0).astype(np.float32)
        g0 = cv2.GaussianBlur(ref, (7, 7), 0).astype(np.float32)
        g1 *= (g0[mask > 0].mean() + 1) / (g1[mask > 0].mean() + 1)        # cancel overall lighting change
        diff = (np.abs(g1 - g0) > 30) & (mask > 0)
        # ignore the parts hidden by people
        change = float(diff.sum()) / max(1, int((mask > 0).sum()))
    return round(max(0.0, score), 2), reasons, round(change, 3)


# ---------------------------------------------------------------- did the camera move?
class ViewCheck:
    """Remembers the whole camera view at the time the zone was drawn and checks that it still matches
    (ORB feature points + RANSAC). If the camera is knocked away, the drawn zone no longer covers the table."""

    def __init__(self, min_inliers=25, max_shift=0.08, every_s=5.0):
        self.orb = cv2.ORB_create(800)
        self.bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        self.min_inliers, self.max_shift, self.every_s = min_inliers, max_shift, every_s
        self.ref = None
        self.ref_kp = self.ref_des = None
        self.moved, self.info, self.checked = False, {}, -1e9

    @staticmethod
    def _small(frame):
        g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
        return cv2.resize(g, (320, 240))

    def set(self, frame):
        self.ref = self._small(frame)
        self.ref_kp, self.ref_des = self.orb.detectAndCompute(self.ref, None)
        self.moved, self.info = False, {}

    def check(self, frame, t):
        if self.ref is None or t - self.checked < self.every_s:
            return self.moved
        self.checked = t
        if self.ref_des is None or len(self.ref_kp) < 30:            # reference view has too little detail to judge
            self.moved, self.info = False, {"note": "reference view has little detail"}
            return False
        cur = self._small(frame)
        kp, des = self.orb.detectAndCompute(cur, None)
        inliers, shift = 0, 1.0
        if des is not None and len(kp) >= 10:
            m = sorted(self.bf.match(self.ref_des, des), key=lambda x: x.distance)[:300]
            m = [x for x in m if x.distance < 64]
            if len(m) >= 8:
                a = np.float32([self.ref_kp[x.queryIdx].pt for x in m])
                b = np.float32([kp[x.trainIdx].pt for x in m])
                M, mask = cv2.estimateAffinePartial2D(a, b, method=cv2.RANSAC, ransacReprojThreshold=4.0)
                if M is not None:
                    inliers = int(mask.sum())
                    shift = float(np.hypot(M[0, 2], M[1, 2])) / 320.0
        self.moved = inliers < self.min_inliers or shift > self.max_shift
        self.info = {"inliers": inliers, "shift": round(shift, 3)}
        return self.moved


# ---------------------------------------------------------------- what is on a plate
def plate_content(frame, box):
    """Is there something on this plate? Compares the plate centre with its own rim, so a coloured or
    shiny plate is not mistaken for food. Returns (centre_minus_rim, centre, rim)."""
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = [int(round(v)) for v in box]
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
    roi = frame[y1:y2, x1:x2]
    if roi.size == 0 or roi.shape[0] < 12 or roi.shape[1] < 12:
        return 0.0, 0.0, 0.0
    rh, rw = roi.shape[:2]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    colourful = (hsv[..., 1] > 80) & (hsv[..., 2] > 60)

    def ell(f):
        m = np.zeros((rh, rw), np.uint8)
        cv2.ellipse(m, (rw // 2, rh // 2), (max(1, int(rw * f / 2)), max(1, int(rh * f / 2))), 0, 0, 360, 1, -1)
        return m > 0
    centre, ring = ell(0.6), ell(0.95) & ~ell(0.78)
    c, r = float(colourful[centre].mean()), float(colourful[ring].mean()) if ring.any() else 0.0
    return round(c - r, 3), round(c, 3), round(r, 3)


# ---------------------------------------------------------------- one table
class Table:
    def __init__(self, tcfg, rules, on_event=None):
        self.id = tcfg["id"]
        self.name = tcfg.get("name", self.id)
        self.zone = tcfg["zone"]                                     # normalised polygon
        # floor: the zone is an area of floor where people sit down to eat (no table). Everyone standing or walking
        # on it also has hands 'inside' it in the picture, so only people SITTING in/at it count as at the table.
        self.floor = bool(tcfg.get("floor"))
        self.inter = tcfg.get("interaction_zone") or grow(self.zone, tcfg.get("interaction_margin", rules["interaction_margin"]))
        self.r = rules
        self.on_event = on_event or (lambda ev: None)
        self.sig = {k: Signal(rules) for k in ("food", "objects", "uncertain", "change", "clear")}
        self.sig["person"] = Signal(dict(rules, clear_s=rules.get("person_clear_s", rules["clear_s"])))
        self.state, self.state_since, self.pending, self.pending_since = "SCENE_UNCERTAIN", _now(), None, None
        self.ref = None                                              # grey image of the empty table (ROI)
        self.last = {}
        self.history = deque(maxlen=200)
        self.last_update = 0.0
        self.seats = {}          # person key -> {"sessions": [[start, end|None]], "last": t, "person_no": n|None}
        self.track_key = {}      # tracker id -> key used before the person was identified
        self.meals = {}          # person key -> [{"start", "last", "end"|None, "bites", "eating"}]
        self.near_since = {}     # tracker id -> when the person came right up to the table
        self.sit_since = {}      # tracker id -> since when the person has been sitting at it (floor areas)
        self.view = ViewCheck(every_s=rules.get("view_check_s", 5.0))
        self.store = Path(rules["store_dir"]) if rules.get("store_dir") else None
        self._load_view()                                            # saved view from when the zone was drawn
        self.day = datetime.now().strftime("%Y%m%d")

    # -- who sits at the table and for how long (same person returning = same key)
    def _seat_key(self, p):
        tid, no = p.get("id"), p.get("person_no")
        if no is not None:
            key = f"P{no}"
            old = self.track_key.pop(tid, None)
            if old and old in self.seats and old != key:          # track got identified: move its time over
                moved = self.seats.pop(old)
                dst = self.seats.setdefault(key, {"sessions": [], "last": moved["last"], "person_no": no})
                dst["sessions"] = sorted(dst["sessions"] + moved["sessions"], key=lambda s: s[0])
                dst["last"] = max(dst["last"], moved["last"])
                self._merge_overlaps(dst)
            if old and old in self.meals and old != key:           # ...and its meal
                self.meals.setdefault(key, [])
                self.meals[key] = sorted(self.meals[key] + self.meals.pop(old), key=lambda m: m["start"])
            return key
        return self.track_key.setdefault(tid, f"T{tid}")

    @staticmethod
    def _merge_overlaps(seat):
        out = []
        for s, e in seat["sessions"]:
            if out and (out[-1][1] is None or s <= out[-1][1]):
                out[-1][1] = None if (out[-1][1] is None or e is None) else max(out[-1][1], e)
            else:
                out.append([s, e])
        seat["sessions"] = out

    def _update_seats(self, at_table, t):
        today = datetime.now().strftime("%Y%m%d")
        if today != self.day:
            self.day, self.seats, self.track_key, self.meals = today, {}, {}, {}
        grace = max(self.r["clear_s"], self.r.get("seat_grace_s", 0))
        present = set()
        for p in at_table:
            key = self._seat_key(p)
            present.add(key)
            seat = self.seats.setdefault(key, {"sessions": [], "last": t, "person_no": p.get("person_no")})
            seat["person_no"] = p.get("person_no", seat["person_no"])
            ss = seat["sessions"]
            if ss and ss[-1][1] is not None and t - ss[-1][1] <= grace:
                ss[-1][1] = None                                   # short absence: same sitting continues
            elif not ss or ss[-1][1] is not None:
                ss.append([t, None])
                self.on_event({"table_id": self.id, "time": datetime.fromtimestamp(t).isoformat(timespec="seconds"),
                               "from": self.state, "to": self.state, "prev_duration_s": 0, "visibility": None,
                               "food_items": [], "objects": [], "person_count": len(at_table),
                               "notes": [f"{self._name(key)} sat down" + (f" (visit {len(ss)})" if len(ss) > 1 else "")]})
            seat["last"] = t
        for key, seat in self.seats.items():
            ss = seat["sessions"]
            if key not in present and ss and ss[-1][1] is None and t - seat["last"] > grace:
                ss[-1][1] = seat["last"]
                self.on_event({"table_id": self.id, "time": datetime.fromtimestamp(t).isoformat(timespec="seconds"),
                               "from": self.state, "to": self.state, "prev_duration_s": int(ss[-1][1] - ss[-1][0]),
                               "visibility": None, "food_items": [], "objects": [], "person_count": len(at_table),
                               "notes": [f"{self._name(key)} left the table after {int(ss[-1][1] - ss[-1][0])}s"]})

    @staticmethod
    def _name(key):
        return f"Person {key[1:]}" if key.startswith("P") else f"Unidentified #{key[1:]}"

    def _update_meals(self, at_table, food_now, t, dish_now=False):
        """Meal starts at the first eating action; finishes after eat_finish_s without one (end = last bite)."""
        eating_keys = set()
        for p in at_table:
            strong = bool(p.get("eating"))
            hint = bool(p.get("eating_hint")) and (food_now or dish_now or not self.r["eating_needs_food"])
            if strong or hint:
                eating_keys.add(self._seat_key(p))
        for key in eating_keys:
            ml = self.meals.setdefault(key, [])
            if not ml or ml[-1]["end"] is not None:
                ml.append({"start": t, "last": t, "end": None, "bites": 1, "eating": True})
                self._meal_event(key, t, f"{self._name(key)} started eating" + (f" (meal {len(ml)})" if len(ml) > 1 else ""))
            else:
                m = ml[-1]
                if not m["eating"]:
                    m["bites"] += 1                                  # a new hand-to-mouth / eating moment
                m["last"], m["eating"] = t, True
        for key, ml in self.meals.items():
            m = ml[-1] if ml else None
            if m is None or m["end"] is not None:
                continue
            if key not in eating_keys:
                m["eating"] = False
                if t - m["last"] >= self.r["eat_finish_s"]:
                    m["end"] = m["last"]
                    self._meal_event(key, t, f"{self._name(key)} finished eating at "
                                     f"{datetime.fromtimestamp(m['end']).strftime('%H:%M:%S')} "
                                     f"(meal {int((m['end'] - m['start']) // 60)} min, {m['bites']} bites)")

    def _meal_event(self, key, t, note):
        self.on_event({"table_id": self.id, "time": datetime.fromtimestamp(t).isoformat(timespec="seconds"),
                       "from": self.state, "to": self.state, "prev_duration_s": 0, "visibility": None,
                       "food_items": [], "objects": [], "person_count": None, "notes": [note], "kind": "meal"})

    def meal_info(self, key, t):
        ml = self.meals.get(key) or []
        if not ml:
            return {"eating_now": False, "meal": None, "meals_today": 0}
        m = ml[-1]
        fmt = lambda x: datetime.fromtimestamp(x).strftime("%H:%M:%S") if x is not None else None
        status = "finished" if m["end"] is not None else "eating" if m["eating"] else "paused"
        return {"eating_now": bool(m["eating"] and m["end"] is None), "meals_today": len(ml),
                "meal": {"status": status, "started": fmt(m["start"]), "last_bite": fmt(m["last"]),
                         "finished": fmt(m["end"]), "bites": m["bites"],
                         "duration_s": int((m["end"] or t) - m["start"]),
                         "finishes_in_s": None if m["end"] is not None else
                         max(0, int(self.r["eat_finish_s"] - (t - m["last"])))}}

    def seat_summary(self, t):
        rows = []
        for key, seat in self.seats.items():
            ss = seat["sessions"]
            done = sum(e - s for s, e in ss if e is not None)
            cur = t - ss[-1][0] if ss and ss[-1][1] is None else 0
            rows.append({**self.meal_info(key, t),
                         "person": self._name(key), "person_no": seat["person_no"], "seated_now": bool(cur),
                         "current_s": int(cur), "total_s": int(done + cur), "visits": len(ss),
                         "sessions": [[datetime.fromtimestamp(s).strftime("%H:%M:%S"),
                                       datetime.fromtimestamp(e).strftime("%H:%M:%S") if e is not None else None] for s, e in ss]})
        rows.sort(key=lambda r: (not r["seated_now"], -r["total_s"]))
        return rows

    # -- reference picture of the empty table (lets us notice unknown things on it)
    def set_reference(self, frame, save=True):
        self.view.set(frame)                                         # whole view, for the camera-moved check
        h, w = frame.shape[:2]
        poly = poly_px(self.zone, w, h)
        x, y, bw, bh = cv2.boundingRect(np.int32(poly))
        self.ref = cv2.cvtColor(frame[max(0, y):y + bh, max(0, x):x + bw], cv2.COLOR_BGR2GRAY)
        if save:
            self._save_view(frame)

    # -- references survive restarts (otherwise a restart while the camera is knocked away
    #    would adopt the wrong view as 'correct')
    def _view_file(self):
        return self.store / f"{self.id}_view.jpg" if self.store else None

    def _save_view(self, frame):
        f = self._view_file()
        if f is not None:
            self.store.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(f), frame)

    def _load_view(self):
        f = self._view_file()
        if f is not None and f.exists():
            img = cv2.imread(str(f))
            if img is not None:
                self.set_reference(img, save=False)
                return True
        return False

    def _real_body(self, k, kc):
        """Is this a real person and not e.g. a dark stool + floor? Needs clear head/shoulders/hips,
        or (only legs/arms visible, e.g. a camera above the table) several clear points forming limb pairs."""
        if k is None or kc is None:
            return True                                               # no pose data: trust the detector
        if sum(kc[i] >= 0.4 for i in (0, 5, 6, 11, 12)) >= self.r["min_body_points"]:
            return True
        clear = [i for i in range(17) if kc[i] >= 0.4]
        pairs = sum(kc[a] >= 0.4 and kc[b] >= 0.4 for a, b in ((5, 7), (7, 9), (6, 8), (8, 10), (11, 13), (13, 15),
                                                               (12, 14), (14, 16), (5, 6), (11, 12)))
        return len(clear) >= 4 and pairs >= 2 and float(np.mean([kc[i] for i in clear])) >= 0.55

    def classify_people(self, people, w, h, t=None):
        """people: [{id, box, kps (17x2) or None, kconf, posture}] -> list of relations."""
        zone, inter = poly_px(self.zone, w, h), poly_px(self.inter, w, h)
        out = []
        for p in people:
            x1, y1, x2, y2 = p["box"]
            k, kc = p.get("kps"), p.get("kconf")

            def kp(i, c=0.3):
                return k[i] if k is not None and kc is not None and kc[i] >= c else None
            hips = [v for v in (kp(11), kp(12)) if v is not None]
            anchor = np.mean(hips, 0) if hips else np.array([(x1 + x2) / 2, y2 - (y2 - y1) * 0.15])
            wrists = [v for v in (kp(9), kp(10)) if v is not None]
            touching = any(inside(wr, zone) for wr in wrists)
            near = inside(anchor, inter) or inside(((x1 + x2) / 2, y2), inter) or \
                box_poly_overlap(p["box"], zone, w, h) > 0.15
            post = p.get("posture", "?")
            if self.floor and post == "lying":
                post = "sitting"            # cross-legged / leaning back on the floor, seen from above (9 Dec: 6% 'lying')
            if not self._real_body(k, kc):
                rel = "unclear"                                      # e.g. a dark stool + floor taken for a person
            elif not near and not touching:
                rel = "away"
            elif post == "sitting":
                rel = "sitting"
            elif self.floor:
                rel = "standing_near"                                # on a floor area only sitting counts (below)
            elif touching:
                rel = "interacting"
            else:
                rel = "standing_near"
            tid = p.get("id")
            if rel in ("sitting", "interacting", "standing_near"):
                self.near_since.setdefault(tid, t if t is not None else 0.0)
            else:
                self.near_since.pop(tid, None)
            dwell = (t - self.near_since[tid]) if (t is not None and tid in self.near_since) else 0.0
            if rel == "sitting":
                self.sit_since.setdefault(tid, t if t is not None else 0.0)
            else:
                self.sit_since.pop(tid, None)
            if self.floor:       # floor area: seated for a while (a passer-by's pose can read 'sitting' for a moment)
                at_table = rel == "sitting" and (t is None or t - self.sit_since[tid] >= self.r.get("floor_sit_s", 10.0))
            else:
                at_table = rel in ("sitting", "interacting") or (rel == "standing_near" and (
                    self.r["count_standing_near"] or dwell >= self.r["near_dwell_s"]))
            out.append({"id": p.get("id"), "person_no": p.get("person_no"), "eating": p.get("eating", False),
                        "eating_hint": p.get("eating_hint", False), "relation": rel, "at_table": at_table,
                        "posture": post, "conf": float(p.get("conf", 1.0))})
        return out

    def update(self, frame, objects, people, t=None):
        """objects: [{label, conf, box(px)}] (full frame or table crop, in frame pixels).
        people:  [{id, box, kps, kconf, posture, conf, person_no (optional, from identity.py),
                   eating (strong: activity model / food in hand), eating_hint (hand at mouth)}]"""
        t = _now() if t is None else t
        r = self.r
        h, w = frame.shape[:2]
        zone = poly_px(self.zone, w, h)
        if self.view.ref is None:
            # no saved view: remember this one (normally the frame the zone was just drawn on)
            self.set_reference(frame) if self.ref is None else (self.view.set(frame), self._save_view(frame))
        vis, reasons, change = visibility(frame, zone, r, self.ref, people)
        if self.view.check(frame, t):
            vis = 0.0
            reasons = ["camera moved - the view no longer matches the drawn zone (check the camera or redraw the zone)"]

        food_set, rel_set, other = set(r["food_labels"]), set(r["food_related"]), set(r["ignore"])
        food, related, objs = [], [], []
        zone_area = max(1.0, float(cv2.contourArea(zone)))
        plates = [o["box"] for o in objects if o["label"] in r["plate_labels"] and o["conf"] >= r["object_conf"]]

        def same_box(a, b):
            ix = max(0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
            u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - ix * iy
            return u > 0 and ix * iy / u > 0.6
        for o in objects:
            x1, y1, x2, y2 = o["box"]
            centre, foot = ((x1 + x2) / 2, (y1 + y2) / 2), ((x1 + x2) / 2, y2 - (y2 - y1) * 0.1)
            if not (inside(centre, zone) or inside(foot, zone)):
                continue                                             # only what lies on the table counts
            lab, cf = o["label"], o["conf"]
            if lab in other or cf < r["class_conf"].get(lab, 0):
                continue
            if lab not in food_set and lab not in r["plate_labels"] and \
                    (x2 - x1) * (y2 - y1) > r["max_zone_cover"] * zone_area:
                continue                                             # as big as the table = the table surface itself
            if lab in food_set and any(same_box(o["box"], pb) for pb in plates) and lab not in ("food", "snack"):
                continue                                             # e.g. white plate called 'cake': the plate check decides
            if lab not in food_set and lab not in r["plate_labels"] and lab not in r["table_objects"]:
                continue                                             # not something that sits on a table
            if lab in food_set and cf >= r["food_conf"]:
                food.append(o)
            elif lab in r["plate_labels"] and cf >= r["object_conf"]:
                diff, _, _ = plate_content(frame, o["box"])
                o = dict(o, plate_content=diff)
                if diff >= r["plate_food_diff"]:                     # something on the plate -> food
                    food.append(dict(o, label=f"food on {lab}"))
                else:
                    related.append(o)                                # empty plate is a dish, not food
            elif lab in rel_set and cf >= r["object_conf"]:
                related.append(o)
            elif lab not in food_set and cf >= r["object_conf"]:
                objs.append(o)
        if (food or related or objs) and vis < r["min_visibility"] and                 all(x.startswith("table ") and "hidden" in x for x in reasons):
            vis = max(vis, r["min_visibility"])                     # we can see objects on it: not hidden
            reasons = [x + " (but objects on it are visible)" for x in reasons]
        rels = self.classify_people(people, w, h, t)
        seen_ids = {p.get("id") for p in people}
        for tid in [x for x in self.near_since if x not in seen_ids and t - self.near_since[x] > 600]:
            self.near_since.pop(tid)
        for tid in [x for x in self.sit_since if x not in seen_ids and t - self.sit_since[x] > 3600]:
            self.sit_since.pop(tid)
        at_table = [p for p in rels if p["at_table"]]
        dishes = [o for o in related if o["label"] in r["plate_labels"]]
        if r["eating_makes_food"] and dishes and not food:
            if any(p.get("eating") or p.get("eating_hint") for p in at_table):
                self._eat_seen = t
            # only while someone is at the table: a plate left behind is judged by the plate check alone
            if at_table and t - getattr(self, "_eat_seen", -1e9) <= r["eat_finish_s"]:
                food.append(dict(dishes[0], label=f"food being eaten ({dishes[0]['label']})"))
        self._update_seats(at_table, t)
        self._update_meals(at_table, bool(food) or self.sig["food"].on, t, dish_now=bool(dishes))

        f_on = self.sig["food"].update(bool(food), t, max([o["conf"] for o in food] or [0]))
        if any(not o["label"].startswith("food being eaten") for o in food):
            self._real_food_t = t                                    # food actually seen (not only inferred)
        p_on = self.sig["person"].update(bool(at_table), t, max([p["conf"] for p in at_table] or [0]))
        o_on = self.sig["objects"].update(bool(related or objs), t,
                                          max([o["conf"] for o in related + objs] or [0]))
        unknown = self.ref is not None and change > r["change_frac"] and not (food or related or objs)
        c_on = self.sig["change"].update(unknown, t)
        u_on = self.sig["uncertain"].update(vis < r["min_visibility"], t)
        clear_on = self.sig["clear"].update(vis >= r["min_visibility"], t)   # EMPTY needs a sustained clear view

        # food that was only inferred from someone eating ends together with that person
        if f_on and not p_on and t - getattr(self, "_real_food_t", -1e9) > r["clear_s"]:
            f_on = False
        if u_on:
            cand = "SCENE_UNCERTAIN"
        elif p_on and f_on:
            cand = "PERSON_AND_FOOD_PRESENT"
        elif f_on:
            cand = "FOOD_PRESENT_NO_PERSON"
        elif p_on:
            cand = "PERSON_PRESENT_NO_FOOD"
        elif o_on:
            cand = "TABLE_OCCUPIED_NO_FOOD"
        elif c_on:
            cand = "SCENE_UNCERTAIN"                                 # something there we cannot name
            reasons = reasons + ["unrecognised object on the table"]
        elif clear_on and vis >= r["min_visibility"]:
            cand = "EMPTY_TABLE"                                     # only after a clear view for confirm_s
        else:
            cand = "SCENE_UNCERTAIN"
            if not reasons:
                reasons = ["waiting for a clear view of the table"]
        self._transition(cand, t, food, related + objs, at_table, vis)

        if self.state == "EMPTY_TABLE" and vis >= 0.8 and t - self.state_since > 30 and change < 0.03 \
                and not self.view.moved:
            self.set_reference(frame)                                # slowly follow lighting changes

        relevant = {"EMPTY_TABLE": ["food", "person", "objects"], "SCENE_UNCERTAIN": ["uncertain"],
                    "FOOD_PRESENT_NO_PERSON": ["food", "person"], "PERSON_PRESENT_NO_FOOD": ["person", "food"],
                    "PERSON_AND_FOOD_PRESENT": ["person", "food"],
                    "TABLE_OCCUPIED_NO_FOOD": ["objects", "food"]}[self.state]
        cert = float(np.mean([self.sig[k].certainty(t) for k in relevant]))
        conf = round(cert * (vis if self.state != "SCENE_UNCERTAIN" else 1.0), 2)
        self.last_update = t
        self.last = {
            "table_id": self.id, "name": self.name, "state": self.state, "label": LABELS[self.state],
            "person_present": p_on, "food_present": f_on,
            "food_items": sorted({o["label"] for o in food}),
            "food_related": sorted({o["label"] for o in related}),
            "other_objects": sorted({o["label"] for o in objs}),
            "person_count": len(at_table), "people_near": [p for p in rels if p["relation"] != "away"],
            "seated": self.seat_summary(t),
            "eating_count": sum(1 for k in self.meals if self.meal_info(k, t)["eating_now"]),
            "unique_people_today": sum(1 for k in self.seats if k.startswith("P")) or len(self.seats),
            "confidence": conf, "visibility": vis, "visibility_issues": reasons, "change_vs_empty": change,
            "camera_moved": self.view.moved, "view_check": self.view.info,
            "state_since": datetime.fromtimestamp(self.state_since).isoformat(timespec="seconds"),
            "state_duration_s": int(t - self.state_since),
            "pending_state": self.pending,
            "last_updated": datetime.fromtimestamp(t).isoformat(timespec="seconds"),
            "detections": [{"label": o["label"], "conf": round(o["conf"], 2), "box": [int(v) for v in o["box"]],
                            "plate_content": o.get("plate_content"),
                            "kind": "food" if o in food else "food_related" if o in related else "object"}
                           for o in food + related + objs],
        }
        return self.last

    def _transition(self, cand, t, food, objs, people, vis):
        if cand == self.state:
            self.pending = None
            return
        if cand != self.pending:
            self.pending, self.pending_since = cand, t
        if t - self.pending_since < self.r["transition_s"]:
            return
        prev, dur = self.state, t - self.state_since
        self.state, self.state_since, self.pending = cand, t, None
        ev = {"table_id": self.id, "time": datetime.fromtimestamp(t).isoformat(timespec="seconds"),
              "from": prev, "to": cand, "prev_duration_s": int(dur), "visibility": vis,
              "food_items": sorted({o["label"] for o in food}), "objects": sorted({o["label"] for o in objs}),
              "person_count": len(people), "notes": self._notes(prev, cand)}
        self.history.appendleft(ev)
        self.on_event(ev)

    @staticmethod
    def _notes(a, b):
        food = lambda s: s in ("FOOD_PRESENT_NO_PERSON", "PERSON_AND_FOOD_PRESENT")
        pers = lambda s: s in ("PERSON_PRESENT_NO_FOOD", "PERSON_AND_FOOD_PRESENT")
        n = []
        if "SCENE_UNCERTAIN" in (a, b):
            n.append("view unclear" if b == "SCENE_UNCERTAIN" else "view clear again")
        else:
            if food(b) and not food(a):
                n.append("food detected")
            if food(a) and not food(b):
                n.append("food removed")
            if pers(b) and not pers(a):
                n.append("person arrived")
            if pers(a) and not pers(b):
                n.append("person left")
            if b == "EMPTY_TABLE":
                n.append("table became empty")
        return n


# ---------------------------------------------------------------- all tables
class TableMonitor:
    def __init__(self, cfg, on_event=None):
        rules = dict(DEFAULTS)
        rules.update({k: v for k, v in (cfg.get("rules") or {}).items()})
        rules["food_labels"] = list(cfg.get("food_labels") or DEFAULT_FOOD)
        rules["food_related"] = list(cfg.get("food_related") or DEFAULT_FOOD_RELATED)
        rules["ignore"] = list(cfg.get("ignore") or DEFAULT_IGNORE)
        self.rules = rules
        self.tables = [Table(t, rules, on_event) for t in (cfg.get("tables") or []) if t.get("zone")]

    def update(self, frame, objects, people, t=None):
        return [tb.update(frame, objects, people, t) for tb in self.tables]

    def stale(self, t=None):
        """Called when analysis stops (camera error): every table becomes uncertain, never empty."""
        t = _now() if t is None else t
        for tb in self.tables:
            if t - tb.last_update > self.rules["stale_s"] and tb.state != "SCENE_UNCERTAIN":
                tb._transition("SCENE_UNCERTAIN", t, [], [], [], 0.0)
                tb._transition("SCENE_UNCERTAIN", t + self.rules["transition_s"], [], [], [], 0.0)

    def crop_regions(self, w, h, pad=0.08):
        """Pixel rectangles around each table zone (for running the object model on an enlarged crop)."""
        out = []
        for tb in self.tables:
            x, y, bw, bh = cv2.boundingRect(np.int32(poly_px(grow(tb.zone, pad), w, h)))
            out.append((tb.id, max(0, x), max(0, y), min(w, x + bw), min(h, y + bh)))
        return out


def draw_tables(frame, monitor):
    """Zone outline, interaction area and the state label on the video."""
    h, w = frame.shape[:2]
    colours = {"EMPTY_TABLE": (200, 200, 200), "FOOD_PRESENT_NO_PERSON": (0, 165, 255),
               "PERSON_PRESENT_NO_FOOD": (255, 160, 0), "PERSON_AND_FOOD_PRESENT": (0, 200, 0),
               "TABLE_OCCUPIED_NO_FOOD": (200, 0, 200), "SCENE_UNCERTAIN": (0, 0, 255)}
    for tb in monitor.tables:
        col = colours[tb.state]
        cv2.polylines(frame, [np.int32(poly_px(tb.inter, w, h))], True, col, 1, cv2.LINE_AA)
        z = np.int32(poly_px(tb.zone, w, h))
        cv2.polylines(frame, [z], True, col, 2, cv2.LINE_AA)
        for d in tb.last.get("detections", []):
            x1, y1, x2, y2 = d["box"]
            c = (0, 200, 255) if d["kind"] == "food" else (255, 200, 0) if d["kind"] == "food_related" else (200, 0, 200)
            cv2.rectangle(frame, (x1, y1), (x2, y2), c, 2)
            cv2.putText(frame, f"{d['label']} {d['conf']:.2f}", (x1, max(12, y1 - 4)), cv2.FONT_HERSHEY_SIMPLEX,
                        0.45, c, 1, cv2.LINE_AA)
        txt = f"{tb.name}: {LABELS[tb.state]} ({tb.last.get('confidence', 0):.2f})"
        x, y = int(z[:, 0].min()), int(z[:, 1].min()) - 8
        (tw, th), _ = cv2.getTextSize(txt, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
        cv2.rectangle(frame, (x, max(0, y - th - 6)), (x + tw + 8, max(th + 6, y + 4)), col, -1)
        cv2.putText(frame, txt, (x + 4, max(th + 2, y)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 1, cv2.LINE_AA)
    return frame
