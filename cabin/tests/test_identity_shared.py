"""Two cameras on one room share one person list: logic test with synthetic appearance vectors."""
import logging
import sys
import tempfile
from pathlib import Path

import numpy as np

CABIN = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CABIN))
from identity import IdentityManager  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
rng = np.random.default_rng(1)
PEOPLE = {}


def look(name, noise=0.08):
    """Appearance sample of a person: a fixed random direction + noise; colour histogram likewise."""
    if name not in PEOPLE:
        b = rng.normal(size=768); c = rng.random(32)
        PEOPLE[name] = (b / np.linalg.norm(b), c)
    b, c = PEOPLE[name]
    b = b + rng.normal(scale=noise, size=768) / np.sqrt(768) * 8
    c = np.abs(c + rng.normal(scale=0.03, size=32))
    c[:16] /= c[:16].sum(); c[16:] /= c[16:].sum()
    return {"body": (b / np.linalg.norm(b)).astype(np.float32), "col": c.astype(np.float32)}


class Crop:
    def __init__(self, name, noise=0.08):
        self.name, self.noise, self.shape = name, noise, (200, 80, 3)


shared = Path(tempfile.mkdtemp())
mk = lambda cam: IdentityManager(CABIN, shared / cam / "store", shared_dir=shared / "room", cam=cam,
                                 log=logging.getLogger(cam), sync_s=0.0, merge_every_s=0.0, roster_max=5)
A, B = mk("ch08"), mk("ch11")
for m in (A, B):
    m.face = None
    m.body.features = lambda crop: look(crop.name, crop.noise)

import time
t = [time.time()]


def step(cam, tid, name, n=6, box=(100, 100, 160, 300), noise=0.08):
    for _ in range(n):
        t[0] += 2
        cam.observe(tid, Crop(name, noise), t[0], box=box)
    return cam.person_no(tid)


def keep(cam, tid, name):
    t[0] += 0.5
    cam.observe(tid, Crop(name), t[0], box=(100, 100, 160, 300))


res = {}
res["X on ch08"] = step(A, 1, "X")
keep(A, 1, "X")
res["X on ch11 (while visible on ch08)"] = step(B, 5, "X", box=(400, 50, 470, 260))
res["Y on ch08"] = step(A, 2, "Y")
res["Z on ch11"] = step(B, 6, "Z")
# a second person on ch08 at the same moment as X cannot be X
keep(A, 1, "X")
res["W on ch08 next to X"] = step(A, 3, "W", box=(300, 100, 360, 300))
print(res)
assert res["X on ch08"] == res["X on ch11 (while visible on ch08)"] == 1, res
assert len({res["Y on ch08"], res["Z on ch11"], res["W on ch08 next to X"], 1}) == 4, res
assert max(res.values()) == 4, "numbers should be 1..4"

# roster cap: room list full (5) -> no number above 5
for i, nm in enumerate(["P", "Q", "R"]):
    t[0] += 200
    res[f"{nm} (list full)"] = step(A, 20 + i, nm)
print(res)
assert max(res.values()) <= 5, res

# a split: X comes back much later looking a bit different and gets a new number on a fresh list, then is merged
shared2 = Path(tempfile.mkdtemp())
C = IdentityManager(CABIN, shared2 / "s", shared_dir=shared2 / "room", cam="ch08", log=logging.getLogger("C"),
                    sync_s=0.0, merge_every_s=0.0, match=0.95, lost_match=0.95, merge_match=0.72)
C.face = None
C.body.features = lambda crop: look(crop.name, crop.noise)
a = step(C, 1, "X"); C.track_lost(1); t[0] += 3000
b = step(C, 2, "X", box=(500, 100, 560, 300))   # strict match -> new number first
t[0] += 1; C.observe(2, Crop("X"), t[0])          # next sync merges the duplicate
print("split:", a, b, "->", C.person_no(2), sorted(C.people))
assert C.person_no(2) == a and sorted(C.people) == [a]

# restart: a new process for ch08 gets the room list back
A2 = mk("ch08"); A2.face = None; A2.body.features = lambda crop: look(crop.name, crop.noise)
print("after restart, people:", sorted(A2.people))
assert 1 in A2.people and A2.people[1]["body"]
print("ALL OK")

# ---- desks: a person looks DIFFERENT from the two sides; the shared desk links them
import yaml
seats = yaml.safe_load(open(CABIN.parent / "pcedge" / "view_pairs.yaml"))
shared3 = Path(tempfile.mkdtemp())
mk3 = lambda cam: IdentityManager(CABIN, shared3 / cam, shared_dir=shared3 / "room", cam=cam, log=logging.getLogger(cam + "-desk"),
                                  sync_s=0.0, merge_every_s=0.0, seats=seats)
E, F = mk3("ch08"), mk3("ch11")
for m in (E, F):
    m.face = None
    m.body.features = lambda crop: look(crop.name, crop.noise)
WH = (704, 576)
def at(cam, desk, h=0.25):
    x, y = next((dx, dy) for k, dx, dy in seats_xy[cam] if k == desk)
    cx, cy, bh = x * 704, y * 576, h * 576
    return (cx - 30, cy - bh / 2, cx + 30, cy + bh / 2)
seats_xy = {c: [(d["id"], d[c][0], d[c][1]) for d in seats["seats"]] for c in ("ch08", "ch11")}
def step3(cam, tid, name, box, n=6, also=None):
    for _ in range(n):
        t[0] += 2
        cam.observe(tid, Crop(name), t[0], box=box, frame_wh=WH)
        if also:
            also()                                     # the other camera keeps seeing its people meanwhile
    return cam.person_no(tid)
def keep3(cam, tid, name, box):
    t[0] += 0.5; cam.observe(tid, Crop(name), t[0], box=box, frame_wh=WH)
x8 = step3(E, 1, "X-front", at("ch08", "D1"))
keep3(E, 1, "X-front", at("ch08", "D1"))
x11 = step3(F, 1, "X-back", at("ch11", "D1"), also=lambda: keep3(E, 1, "X-front", at("ch08", "D1")))         # different look, same desk
print("desk link:", x8, x11)
assert x8 == x11, (x8, x11)
keep3(E, 1, "X-front", at("ch08", "D1"))
y11 = step3(F, 2, "Y-back", at("ch11", "D6"), also=lambda: keep3(E, 1, "X-front", at("ch08", "D1")))         # someone at another desk: new number
print("other desk:", y11)
assert y11 != x8

# ch11 numbers the person while ch08's info is stale -> two numbers at one desk -> merged into one
shared4 = Path(tempfile.mkdtemp())
mk4 = lambda cam: IdentityManager(CABIN, shared4 / cam, shared_dir=shared4 / "room", cam=cam, log=logging.getLogger(cam + "-race"),
                                  sync_s=0.0, merge_every_s=0.0, seats=seats)
G, K = mk4("ch08"), mk4("ch11")
for m in (G, K):
    m.face = None
    m.body.features = lambda crop: look(crop.name, crop.noise)
a8 = step3(G, 1, "Z-front", at("ch08", "D7"))
t[0] += 30                                              # ch08's last sighting is now stale
b11 = step3(K, 1, "Z-back", at("ch11", "D7"))
print("before:", a8, b11)
assert a8 != b11
for _ in range(3):
    keep3(G, 1, "Z-front", at("ch08", "D7")); keep3(K, 1, "Z-back", at("ch11", "D7"))
print("after:", G.person_no(1), K.person_no(1))
assert G.person_no(1) == K.person_no(1) == min(a8, b11)
print("DESK TESTS OK")
