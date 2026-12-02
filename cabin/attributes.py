"""Per-person attributes for the Cabin Monitor: PPE (SH17 YOLOv8n), clothing regions (SegFormer-B0)
and clothing colour (OpenCV). All functions work on ONE tracked person crop; the Model Manager in
cabin_monitor.py decides when they run.

Honesty rules built in:
  * PPE item is reported "seen" only when detected with conf >= threshold in >= vote_k of the last
    vote_n checks, and face items (mask, glasses, helmet...) only when the head is big enough.
  * "missing" is only reported for items listed in ppe.required, and only when the relevant body part
    (head / hands) was clearly visible in the recent checks. Otherwise state = "not visible".
  * Clothing TYPE is limited to what SegFormer-B0 (ATR classes) can support: top / trousers / skirt /
    dress region + sleeve length from visible arm skin. It cannot tell T-shirt vs hoodie vs jacket.
  * Colour = approximate dominant colours of the garment pixels, with a reliability score.
"""
import time
from collections import deque

import cv2
import numpy as np

# ------------------------------------------------------------------ PPE
PPE_ITEMS = {            # SH17 class -> (display name, body part that must be visible to judge it)
    "glasses": ("Glasses", "head"), "face-mask": ("Face mask", "head"), "face-guard": ("Face shield", "head"),
    "helmet": ("Helmet", "head"), "ear-mufs": ("Ear muffs", "head"), "gloves": ("Gloves", "hands"),
    "safety-vest": ("Safety vest", "body"), "safety-suit": ("Safety suit", "body"),
    "medical-suit": ("Medical suit", "body"), "shoes": ("Shoes", "feet"),
}
PART_CLASSES = {"head": "head", "hands": "hands", "feet": "foot"}


class PPEState:
    def __init__(self, n):
        self.hist = {k: deque(maxlen=n) for k in PPE_ITEMS}      # per item: conf or 0 per check
        self.part = {k: deque(maxlen=n) for k in ("head", "hands", "feet", "body")}
        self.at = 0.0                                              # last check time
        self.boxes = []                                            # last detections (frame coords)
        self.face = None                                           # best face/head box of last check


def run_ppe(model, frame, person_box, st, cfg):
    """Detect PPE inside one (padded) person crop. Updates st in place. Returns inference ms."""
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = person_box
    px, py = (x2 - x1) * 0.1, (y2 - y1) * 0.1
    cx1, cy1, cx2, cy2 = int(max(0, x1 - px)), int(max(0, y1 - py)), int(min(w, x2 + px)), int(min(h, y2 + py))
    crop = frame[cy1:cy2, cx1:cx2]
    if crop.size == 0:
        return 0.0
    t = time.perf_counter()
    r = model(crop, imgsz=cfg.get("imgsz", 416), conf=0.25, verbose=False)[0]
    ms = (time.perf_counter() - t) * 1000
    names = r.names
    best, parts, boxes, face = {}, {"head": 0, "hands": 0, "feet": 0}, [], None
    min_head = cfg.get("min_head_px", 60)
    for c, s, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.cpu().numpy()):
        n = names[int(c)]
        b = b + [cx1, cy1, cx1, cy1]
        if n == "face" and s >= 0.5 and (face is None or s > face[1]):   # a real face, not back of head
            face = (n, s, b)
        if n == "head" and (b[3] - b[1]) >= min_head:
            parts["head"] = max(parts["head"], s)
        elif n == "hands":
            parts["hands"] = max(parts["hands"], s)
        elif n == "foot":
            parts["feet"] = max(parts["feet"], s)
        if n in PPE_ITEMS:
            thr = cfg.get("conf", {}).get(n, cfg.get("default_conf", 0.5))
            if s >= thr:
                best[n] = max(best.get(n, 0), s)
                boxes.append((PPE_ITEMS[n][0], float(s), b))
    body_ok = (y2 - y1) >= cfg.get("min_person_px", 120)
    st.part["body"].append(1.0 if body_ok else 0.0)
    for k in ("head", "hands", "feet"):
        st.part[k].append(parts[k])
    for k, (_, part) in PPE_ITEMS.items():
        # face items on a small / missing head are not trusted (distant faces gave false "mask")
        ok = part != "head" or parts["head"] > 0
        st.hist[k].append(best.get(k, 0.0) if ok else 0.0)
    st.boxes, st.at = boxes, time.time()
    st.face = face[2] if face else None
    return ms


def ppe_summary(st, cfg):
    """[{item, state: seen|missing|not visible, conf}] - only items that are seen, or required."""
    k_need = cfg.get("vote_k", 3)
    required = set(cfg.get("required", []))
    out = []
    for k, (name, part) in PPE_ITEMS.items():
        h = list(st.hist[k])
        hits = [v for v in h if v > 0]
        if len(hits) >= min(k_need, max(1, len(h))) and len(h) >= min(k_need, 2):
            out.append({"item": name, "state": "seen", "conf": round(max(hits), 2)})
        elif k in required:
            vis = sum(1 for v in st.part[part] if v > 0)
            state = "missing" if vis >= k_need and not hits else "not visible" if vis < k_need else "unsure"
            out.append({"item": name, "state": state, "conf": None})
    return out


# ------------------------------------------------------------------ clothing (SegFormer-B0, ATR labels)
class Segformer:
    MEAN = np.array([0.485, 0.456, 0.406], np.float32)
    STD = np.array([0.229, 0.224, 0.225], np.float32)

    def __init__(self, path, threads=2):
        import torch
        from transformers import SegformerForSemanticSegmentation
        self.torch = torch
        self.model = SegformerForSemanticSegmentation.from_pretrained(str(path)).eval()
        self.labels = {int(k): v for k, v in self.model.config.id2label.items()}
        self.ids = {v: k for k, v in self.labels.items()}

    def __call__(self, crop_bgr, size=256):
        x = cv2.resize(cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2RGB), (size, size)).astype(np.float32) / 255.0
        x = self.torch.from_numpy(((x - self.MEAN) / self.STD).transpose(2, 0, 1)[None].copy())
        with self.torch.inference_mode():
            prob = self.model(pixel_values=x).logits.softmax(1)[0].numpy()      # C x s/4 x s/4
        return prob.argmax(0), prob.max(0)


def run_clothing(seg, frame, person_box, cfg):
    """Returns (result dict, ms). result: {upper:{type,sleeves,colours,conf}, lower:{...}}"""
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = [int(v) for v in person_box]
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
    crop = frame[y1:y2, x1:x2]
    if crop.shape[0] < 80 or crop.shape[1] < 40:
        return None, 0.0
    t = time.perf_counter()
    lab, conf = seg(crop, cfg.get("size", 256))
    ms = (time.perf_counter() - t) * 1000
    lab = cv2.resize(lab.astype(np.uint8), (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_NEAREST)
    conf = cv2.resize(conf, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_LINEAR)
    I = seg.ids
    m = {k: lab == I[k] for k in ("Upper-clothes", "Dress", "Pants", "Skirt", "Left-arm", "Right-arm", "Scarf")}
    total = lab.size
    res = {}
    # Upper: ATR "Dress" is often given to shirts seen from the front, so treat it as part of the top
    # unless there is clearly no lower garment and it reaches far down the body.
    upper = m["Upper-clothes"] | m["Dress"] | m["Scarf"]
    lower = m["Pants"] | m["Skirt"]
    min_frac = cfg.get("min_region_frac", 0.04)
    if upper.sum() / total >= min_frac:
        arms = (m["Left-arm"] | m["Right-arm"]).sum()
        ratio = arms / max(1, upper.sum())
        sleeves = "short sleeves" if ratio > cfg.get("short_sleeve_ratio", 0.12) else "long sleeves"
        ys = np.where(upper.any(1))[0]
        is_dress = m["Dress"].sum() > m["Upper-clothes"].sum() and lower.sum() / total < 0.02 \
            and (ys.max() - ys.min()) > crop.shape[0] * 0.6
        res["upper"] = {"type": "Dress (low confidence)" if is_dress else "Top", "sleeves": sleeves,
                        "conf": round(float(conf[upper].mean()), 2), "colours": colours(crop, upper)}
    if lower.sum() / total >= min_frac:
        kind = "Trousers / jeans" if m["Pants"].sum() >= m["Skirt"].sum() else "Skirt / shorts"
        res["lower"] = {"type": kind, "conf": round(float(conf[lower].mean()), 2), "colours": colours(crop, lower)}
    return res, ms


# ------------------------------------------------------------------ colour (OpenCV only)
def _grey_world(img):
    """Mild grey-world white balance (50% strength) against the camera's colour cast."""
    f = img.astype(np.float32)
    mean = f.reshape(-1, 3).mean(0) + 1e-3
    gain = 1 + 0.5 * (mean.mean() / mean - 1)
    return np.clip(f * gain, 0, 255).astype(np.uint8)


def _name(hh, s, v):
    """Name one HSV colour (OpenCV ranges H 0-179, S/V 0-255)."""
    if v < 50:
        return "black"
    if s < 45:
        return "white" if v > 190 else "grey"
    if hh < 8 or hh >= 170:
        base = "pink" if (s < 130 and v > 170) else "red"
    elif hh < 21:
        base = "brown" if v < 150 else "orange"
    elif hh < 34:
        base = "yellow" if v > 120 else "brown"
    elif hh < 85:
        base = "green"
    elif hh < 130:
        base = "blue"
    elif hh < 155:
        base = "purple"
    else:
        base = "pink"
    return ("dark " + base) if v < 95 and base not in ("brown",) else base


def colours(crop, mask, k=3):
    """Dominant colours of masked garment pixels. Returns [{name, share}] + reliability."""
    mk = cv2.erode(mask.astype(np.uint8), np.ones((3, 3), np.uint8))       # drop edge / background pixels
    if mk.sum() < 150:
        mk = mask.astype(np.uint8)
    px = _grey_world(crop)[mk.astype(bool)]
    if len(px) < 60:
        return {"list": [], "reliability": 0.0}
    if len(px) > 4000:
        px = px[np.random.default_rng(0).choice(len(px), 4000, replace=False)]
    hsv = cv2.cvtColor(px.reshape(-1, 1, 3), cv2.COLOR_BGR2HSV).reshape(-1, 3).astype(np.float32)
    # k-means in a hue-aware space (circular hue) so stripes give two colours instead of a muddy mean
    ang = hsv[:, 0] * (2 * np.pi / 180)
    feat = np.stack([np.cos(ang) * hsv[:, 1], np.sin(ang) * hsv[:, 1], hsv[:, 2] * 1.2], 1).astype(np.float32)
    k = min(k, len(feat))
    _, lbl, _ = cv2.kmeans(feat, k, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0), 2,
                           cv2.KMEANS_PP_CENTERS)
    shares = {}
    for i in range(k):
        sel = hsv[lbl.ravel() == i]
        if len(sel) == 0:
            continue
        hh = np.median(sel[:, 0]); s = np.median(sel[:, 1]); v = np.median(sel[:, 2])
        n = _name(hh, s, v)
        shares[n] = shares.get(n, 0) + len(sel) / len(hsv)
    top = sorted(shares.items(), key=lambda t: -t[1])
    out = [{"name": n, "share": round(sh, 2)} for n, sh in top if sh >= 0.2][:2]
    # reliability: how dominant the top colour is x enough pixels; lighting is never perfect, so cap 0.9
    rel = min(0.9, (top[0][1] if top else 0) * min(1.0, mk.sum() / 1500))
    return {"list": out, "reliability": round(float(rel), 2)}


def describe_colours(c):
    return " + ".join(x["name"] for x in c.get("list", [])) or "?"


# ------------------------------------------------------------------ appearance-based gender estimate (opt-in)
class GenderNet:
    """Ensemble of two face gender models, P(male) averaged:
      * InsightFace 'genderage' (buffalo_l, 96x96 face, 1.3 MB, ~2 ms)  -> [female, male, age/100]
      * ONNX Model Zoo 'gender_googlenet' (Adience, 224x224, ~140 ms)  -> [male, female]
    Only meaningful on a clearly visible, roughly frontal face."""

    def __init__(self, path_googlenet, path_insight=None):
        self.g = cv2.dnn.readNetFromONNX(str(path_googlenet)) if path_googlenet else None
        self.i = cv2.dnn.readNetFromONNX(str(path_insight)) if path_insight else None

    def __call__(self, frame, box, use_googlenet=True):
        h, w = frame.shape[:2]
        x1, y1, x2, y2 = [float(v) for v in box]
        t = time.perf_counter()
        probs, age = [], None
        if self.i is not None:                                   # InsightFace-style centre/scale crop
            cx, cy, s = (x1 + x2) / 2, (y1 + y2) / 2, max(x2 - x1, y2 - y1) * 1.5
            M = np.float32([[96 / s, 0, 48 - cx * 96 / s], [0, 96 / s, 48 - cy * 96 / s]])
            c = cv2.warpAffine(frame, M, (96, 96), borderValue=0)
            self.i.setInput(cv2.dnn.blobFromImage(c, 1.0, (96, 96), (0, 0, 0), swapRB=True))
            o = self.i.forward()[0]
            e = np.exp(o[:2] - o[:2].max())
            probs.append(float(e[1] / e.sum()))
            age = int(round(float(o[2]) * 100))
        if self.g is not None and use_googlenet:
            px, py = (x2 - x1) * 0.2, (y2 - y1) * 0.2
            c = frame[int(max(0, y1 - py)):int(min(h, y2 + py)), int(max(0, x1 - px)):int(min(w, x2 + px))]
            if c.size:
                self.g.setInput(cv2.dnn.blobFromImage(c, 1.0, (224, 224), (104, 117, 123)))
                probs.append(float(self.g.forward()[0][0]))
        if not probs:
            return None
        pm = float(np.mean(probs))
        lab = "Male" if pm >= 0.5 else "Female"
        return lab, (pm if pm >= 0.5 else 1 - pm), (time.perf_counter() - t) * 1000, age


def gender_summary(votes, cfg):
    """votes: deque of (label, prob). Answer only when enough checks agree."""
    if len(votes) < cfg.get("min_votes", 3):
        return {"label": "unknown", "conf": None, "checks": len(votes)}
    votes = [v for v in votes if v[1] >= cfg.get("min_prob", 0.6)]      # ignore near-50/50 single estimates
    if len(votes) < cfg.get("min_votes", 3):
        return {"label": "unknown", "conf": None, "checks": len(votes)}
    labs = [l for l, _ in votes]
    top = max(set(labs), key=labs.count)
    agree = labs.count(top) / len(labs)
    if agree < cfg.get("min_agree", 0.7):
        return {"label": "unsure", "conf": None, "checks": len(votes)}
    conf = float(np.mean([p for l, p in votes if l == top])) * agree
    return {"label": top, "conf": round(conf, 2), "checks": len(votes)}
