"""People counting: simple centroid tracker + virtual door lines (IN / OUT by crossing direction)."""
import csv
import json
import math
import threading
from datetime import datetime
from pathlib import Path

import cv2


class Tracker:
    """Matches person boxes between detection rounds by nearest centre (greedy)."""

    def __init__(self, max_jump=0.30, max_missed=4):
        self.max_jump = max_jump      # max move between rounds, as fraction of frame diagonal
        self.max_missed = max_missed  # rounds a track may be unseen before it is dropped
        self.tracks = {}              # id -> {"c": (x, y), "box": (x, y, w, h), "missed": n, "side": {door: s}}
        self.next_id = 1

    def update(self, boxes, w, h):
        limit = self.max_jump * math.hypot(w, h)
        centres = [(x + bw / 2, y + bh * 0.75) for x, y, bw, bh in boxes]   # lower body = more stable
        pairs = sorted(((math.dist(t["c"], c), tid, i) for tid, t in self.tracks.items()
                        for i, c in enumerate(centres)), key=lambda p: p[0])
        used_t, used_c = set(), set()
        for dist, tid, i in pairs:
            if dist > limit or tid in used_t or i in used_c:
                continue
            used_t.add(tid); used_c.add(i)
            t = self.tracks[tid]
            t["prev"], t["c"], t["box"], t["missed"] = t["c"], centres[i], boxes[i], 0
        for tid in list(self.tracks):
            if tid not in used_t:
                self.tracks[tid]["missed"] += 1
                self.tracks[tid]["prev"] = self.tracks[tid]["c"]
                if self.tracks[tid]["missed"] > self.max_missed:
                    del self.tracks[tid]
        for i, c in enumerate(centres):
            if i not in used_c:
                self.tracks[self.next_id] = {"c": c, "prev": c, "box": boxes[i], "missed": 0, "side": {}}
                self.next_id += 1
        return self.tracks


def _side(p, a, b):
    v = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    return 1 if v > 0 else -1 if v < 0 else 0


class DoorCounter:
    """Doors are lines in normalised coords (0-1). Crossing from the line's left side (-1) to its
    right side (+1) counts as IN, unless the door is flipped."""

    def __init__(self, store_dir, default_doors, margin=0.05):
        self.margin = margin            # dead band each side of a line, fraction of picture height
        self.lock = threading.Lock()
        self.store = Path(store_dir)
        self.store.mkdir(parents=True, exist_ok=True)
        self.lines_file = self.store / "doors.json"
        self.counts_file = self.store / "counts.json"
        self.doors = default_doors
        if self.lines_file.exists():
            try:
                self.doors = json.loads(self.lines_file.read_text())
            except Exception:
                pass
        self.counts = {d["name"]: {"in": 0, "out": 0} for d in self.doors}
        self.date = datetime.now().strftime("%Y-%m-%d")
        if self.counts_file.exists():
            try:
                saved = json.loads(self.counts_file.read_text())
                if saved.get("date") == self.date:
                    self.counts.update(saved["counts"])
            except Exception:
                pass
        self.recent = []
        self.tracker = Tracker()

    # ---------------------------------------------------------------- config
    def set_door(self, idx, x1, y1, x2, y2):
        with self.lock:
            self.doors[idx].update(x1=x1, y1=y1, x2=x2, y2=y2)
            self._save_lines()

    def flip(self, idx):
        with self.lock:
            self.doors[idx]["flip"] = not self.doors[idx].get("flip", False)
            self._save_lines()

    def reset(self):
        with self.lock:
            self.counts = {d["name"]: {"in": 0, "out": 0} for d in self.doors}
            self.recent = []
            self._save_counts()

    def _save_lines(self):
        self.lines_file.write_text(json.dumps(self.doors, indent=2))

    def _save_counts(self):
        self.counts_file.write_text(json.dumps({"date": self.date, "counts": self.counts}, indent=2))

    # ---------------------------------------------------------------- main
    def update(self, person_boxes, w, h):
        """Feed one detection round. Returns list of new crossing events."""
        events = []
        with self.lock:
            today = datetime.now().strftime("%Y-%m-%d")
            if today != self.date:      # new day -> start from zero
                self.date = today
                self.counts = {d["name"]: {"in": 0, "out": 0} for d in self.doors}
            tracks = self.tracker.update(person_boxes, w, h)
            for tid, t in tracks.items():
                if t["missed"]:
                    continue
                for d in self.doors:
                    a, b = (d["x1"] * w, d["y1"] * h), (d["x2"] * w, d["y2"] * h)
                    seg = math.hypot(b[0] - a[0], b[1] - a[1]) or 1
                    px, py = t["c"]
                    # position along the door line (0..1) and signed distance from it (pixels)
                    along = ((px - a[0]) * (b[0] - a[0]) + (py - a[1]) * (b[1] - a[1])) / seg ** 2
                    dist = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) / seg
                    if not -0.15 <= along <= 1.15:
                        continue                       # not in front of this door
                    if abs(dist) < self.margin * h:
                        continue                       # inside the dead band: ignore wobble
                    side = 1 if dist > 0 else -1
                    before = t["side"].get(d["name"])
                    t["side"][d["name"]] = side
                    if before is not None and before != side:
                        to_side = side
                        direction = "in" if (to_side > 0) != bool(d.get("flip")) else "out"
                        self.counts[d["name"]][direction] += 1
                        ev = {"time": datetime.now().strftime("%H:%M:%S"), "door": d["name"],
                              "dir": direction, "id": tid}
                        events.append(ev)
                        self.recent.insert(0, ev)
                        self._log(ev)
            del self.recent[30:]
            if events:
                self._save_counts()
        return events

    def _log(self, ev):
        f = self.store / f"crossings_{self.date}.csv"
        new = not f.exists()
        with f.open("a", newline="") as fh:
            wr = csv.writer(fh)
            if new:
                wr.writerow(["date", "time", "door", "direction", "track_id"])
            wr.writerow([self.date, ev["time"], ev["door"], ev["dir"], ev["id"]])

    def summary(self):
        with self.lock:
            total_in = sum(c["in"] for c in self.counts.values())
            total_out = sum(c["out"] for c in self.counts.values())
            return {"doors": [dict(d, **self.counts[d["name"]]) for d in self.doors],
                    "total_in": total_in, "total_out": total_out,
                    "inside": max(0, total_in - total_out), "recent": self.recent[:15],
                    "tracking": sum(1 for t in self.tracker.tracks.values() if not t["missed"])}

    # ---------------------------------------------------------------- drawing
    def draw(self, img):
        h, w = img.shape[:2]
        colors = [(0, 200, 255), (255, 0, 200), (0, 255, 120), (255, 200, 0)]
        with self.lock:
            for i, d in enumerate(self.doors):
                col = colors[i % len(colors)]
                a = (int(d["x1"] * w), int(d["y1"] * h))
                b = (int(d["x2"] * w), int(d["y2"] * h))
                cv2.line(img, a, b, col, 3)
                # arrow pointing to the IN side
                mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                nx, ny = -(b[1] - a[1]), (b[0] - a[0])
                n = math.hypot(nx, ny) or 1
                s = -1 if d.get("flip") else 1
                tip = (int(mx + s * nx / n * 35), int(my + s * ny / n * 35))
                cv2.arrowedLine(img, (int(mx), int(my)), tip, col, 2, tipLength=0.4)
                c = self.counts[d["name"]]
                cv2.putText(img, f"{d['name']}  IN {c['in']}  OUT {c['out']}", (a[0] + 5, a[1] - 8),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.55, col, 2, cv2.LINE_AA)
                cv2.putText(img, "IN", (tip[0] + 3, tip[1]), cv2.FONT_HERSHEY_SIMPLEX, 0.5, col, 2, cv2.LINE_AA)
            for tid, t in self.tracker.tracks.items():
                if t["missed"]:
                    continue
                cx, cy = int(t["c"][0]), int(t["c"][1])
                cv2.circle(img, (cx, cy), 5, (0, 0, 255), -1)
                cv2.putText(img, f"#{tid}", (cx + 6, cy), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 255), 2,
                            cv2.LINE_AA)
            total_in = sum(c["in"] for c in self.counts.values())
            total_out = sum(c["out"] for c in self.counts.values())
            label = f"IN {total_in}   OUT {total_out}   INSIDE {max(0, total_in - total_out)}"
            cv2.rectangle(img, (0, h - 34), (w, h), (0, 0, 0), -1)
            cv2.putText(img, label, (10, h - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2, cv2.LINE_AA)
        return img
