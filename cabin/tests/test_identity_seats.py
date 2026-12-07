"""Tests for seat time tracking (table_monitor) and identity matching rules (identity.py).

Seat tests use made-up detections. Identity tests run the REAL re-ID model on synthetic person
images (coloured clothing on a figure), so they check the matching rules and model plumbing -
not accuracy on real people, which needs real footage.
Run:  python tests/test_identity_seats.py
"""
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import table_monitor as TM  # noqa: E402
from identity import IdentityManager  # noqa: E402

RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))


# ---------------------------------------------------------------- seats
W, H = 960, 720
ZONE = [[0.30, 0.45], [0.70, 0.45], [0.75, 0.80], [0.25, 0.80]]
SCENE = np.random.default_rng(1).integers(60, 200, (H, W, 3)).astype(np.uint8)


def sitter(tid, no=None, cx=0.5):
    x1, x2 = (cx - 0.08) * W, (cx + 0.08) * W
    k = np.zeros((17, 2), np.float32); kc = np.zeros(17, np.float32)
    k[11] = k[12] = [(x1 + x2) / 2, 0.47 * H]; kc[11] = kc[12] = 0.9
    k[5] = [x1 + 10, 0.25 * H]; k[6] = [x2 - 10, 0.25 * H]; kc[5] = kc[6] = 0.9        # shoulders
    k[9] = [cx * W - 20, 0.6 * H]; k[10] = [cx * W + 20, 0.6 * H]; kc[9] = kc[10] = 0.9
    return {"id": tid, "person_no": no, "box": [x1, 0.15 * H, x2, 0.75 * H], "kps": k, "kconf": kc,
            "posture": "sitting", "conf": 0.9}


def run(m, secs, people, t0, step=0.5):
    t, s = t0, None
    while t < t0 + secs:
        s = m.update(SCENE, [], people, t)[0]; t += step
    return s, t


def seat(s, name):
    return next((r for r in s["seated"] if r["person"] == name), None)


m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
s, t = run(m, 60, [sitter(1, no=1)], 0)
s, t = run(m, 60, [], t)                                    # Person 1 away for a minute
s, t = run(m, 30, [sitter(7, no=1)], t)                     # comes back with a NEW track id, same person
r = seat(s, "Person 1")
check("same person returns (new track) -> one person, 2 visits", r and r["visits"] == 2 and len(s["seated"]) == 1,
      s["seated"])
check("total seated time adds both visits (~90 s)", r and 85 <= r["total_s"] <= 95, r and r["total_s"])
check("seated_now true while sitting again", r and r["seated_now"], r)
check("unique people today = 1", s["unique_people_today"] == 1, s["unique_people_today"])

m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
s, t = run(m, 30, [sitter(1, no=1)], 0)
s, t = run(m, 3, [], t)                                     # 3 s gap < clear_s (6 s)
s, t = run(m, 30, [sitter(1, no=1)], t)
r = seat(s, "Person 1")
check("short gap (3 s) -> same sitting, 1 visit", r and r["visits"] == 1, r)

m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
s, t = run(m, 30, [sitter(1, no=1, cx=0.4), sitter(2, no=2, cx=0.6)], 0)
check("two different people -> two rows", len(s["seated"]) == 2 and s["unique_people_today"] == 2, s["seated"])

m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
s, t = run(m, 10, [sitter(5)], 0)                           # not identified yet (photos being collected)
check("unidentified sitter tracked as 'Unidentified #5'", seat(s, "Unidentified #5") is not None, s["seated"])
s, t = run(m, 20, [sitter(5, no=3)], t)                     # now identified as Person 3
r = seat(s, "Person 3")
check("identified later -> time moved to Person 3, no duplicate", r and len(s["seated"]) == 1 and r["total_s"] >= 28,
      s["seated"])

m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
s, t = run(m, 20, [sitter(1, no=1)], 0)
s, t = run(m, 25, [], t)                                    # longer than seat_grace_s (20 s)
r = seat(s, "Person 1")
check("person left -> seated_now false, session closed", r and not r["seated_now"] and r["sessions"][-1][1], r)

# ---------------------------------------------------------------- identity (real models, synthetic people)
def figure(top, bottom, seed, w=110, h=260):
    """A simple person-like image: head, coloured top, coloured trousers, on a grey background, with noise."""
    rng = np.random.default_rng(seed)
    img = np.full((h, w, 3), 150, np.uint8)
    cv2.circle(img, (w // 2, 28), 20, (140, 170, 210), -1)
    cv2.rectangle(img, (18, 50), (w - 18, 140), top, -1)
    cv2.rectangle(img, (24, 140), (w // 2 - 3, h - 8), bottom, -1)
    cv2.rectangle(img, (w // 2 + 3, 140), (w - 24, h - 8), bottom, -1)
    img = cv2.warpAffine(img, np.float32([[1, 0, rng.integers(-5, 6)], [0, 1, rng.integers(-5, 6)]]), (w, h),
                         borderValue=(150, 150, 150))
    return np.clip(img.astype(np.int16) + rng.integers(-12, 13, img.shape), 0, 255).astype(np.uint8)


RED_BLUE = ((40, 40, 200), (160, 60, 20))       # BGR: red top, blue jeans
GREEN_BLACK = ((60, 170, 60), (25, 25, 25))     # green top, black trousers


def feed(idm, tid, colours, t0, seed0, gender=None, n=5):
    t = t0
    for i in range(n):
        idm.observe(tid, figure(*colours, seed=seed0 + i), t, gender=gender, every_s=1.0)
        t += 1.1
    return t


with tempfile.TemporaryDirectory() as d:
    idm = IdentityManager(HERE, d, min_age_s=0)
    t = feed(idm, 1, RED_BLUE, 0, 10)
    a = idm.person_no(1)
    idm.track_lost(1, t)
    t = feed(idm, 2, GREEN_BLACK, t + 5, 20)
    b = idm.person_no(2)
    idm.track_lost(2, t)
    check("different clothes -> different people", a is not None and b is not None and a != b, (a, b))

    t = feed(idm, 3, RED_BLUE, t + 60, 30)                  # red/blue comes back, new track id
    check("same clothes returns (new track) -> same person", idm.person_no(3) == a,
          (idm.person_no(3), a, idm.match_score(3)))
    st, _ = idm.tracks[3], None
    sim_same, why_same = idm.similarity(st, a)
    sim_diff, why_diff = idm.similarity(st, b)
    check("same-person score above threshold, other below", sim_same >= idm.match > sim_diff,
          f"same {sim_same:.2f} {why_same} / diff {sim_diff:.2f} {why_diff}")

    # someone visible right now cannot also be the newcomer: track 3 (= person a) and the look-alike
    # track 4 are both in the picture, frame after frame
    for i in range(6):
        idm.observe(3, figure(*RED_BLUE, seed=70 + i), t, every_s=1.0)
        idm.observe(4, figure(*RED_BLUE, seed=40 + i), t, every_s=1.0)
        t += 1.1
    check("identical-looking 2nd person while 1st is still visible -> new person", idm.person_no(4) not in (a, None),
          (idm.person_no(4), a))
    idm.track_lost(3, t); idm.track_lost(4, t)

with tempfile.TemporaryDirectory() as d:                    # gender cross-check
    idm = IdentityManager(HERE, d, min_age_s=0)
    t = feed(idm, 1, RED_BLUE, 0, 10, gender={"label": "Male", "conf": 0.9})
    a = idm.person_no(1); idm.track_lost(1, t)
    t = feed(idm, 2, RED_BLUE, t + 60, 50, gender={"label": "Female", "conf": 0.9})
    check("same clothes but confidently different gender -> different person", idm.person_no(2) != a,
          (idm.person_no(2), a, idm.similarity(idm.tracks[2], a)))

with tempfile.TemporaryDirectory() as d:                    # face rules with synthetic embeddings
    idm = IdentityManager(HERE, d, min_age_s=0)
    t = feed(idm, 1, RED_BLUE, 0, 10)
    a = idm.person_no(1); idm.track_lost(1, t)
    v = np.random.default_rng(3).normal(size=128).astype(np.float32); v /= np.linalg.norm(v)
    u = np.random.default_rng(4).normal(size=128).astype(np.float32); u /= np.linalg.norm(u)
    idm.people[a]["face"] = [v]
    st = {"body": [idm.body.features(figure(*RED_BLUE, seed=99))], "face": [v], "gender": None}
    s_match, w1 = idm.similarity(st, a)
    st["face"] = [u]
    s_diff, w2 = idm.similarity(st, a)
    check("face match raises score, different face lowers it", s_match > s_diff + 0.3, f"{s_match:.2f} {w1} / {s_diff:.2f} {w2}")
    check("face models loaded (YuNet + SFace)", idm.face is not None)


with tempfile.TemporaryDirectory() as d:                    # left 22 s ago, old track not cleared yet -> still matched
    idm = IdentityManager(HERE, d, min_age_s=0)
    t = feed(idm, 1, RED_BLUE, 0, 10)
    a = idm.person_no(1)                                    # NOTE: no track_lost() - like a track kept for 30 s
    t = feed(idm, 2, RED_BLUE, t + 22, 60)
    check("returns while old track not yet cleared -> same person", idm.person_no(2) == a, (idm.person_no(2), a))

w = max(len(n) for n, _, _ in RESULTS)
for n, ok, d in RESULTS:
    print(f"{'PASS' if ok else 'FAIL'}  {n:<{w}}  {'' if ok else d}")
print(f"\n{sum(ok for _, ok, _ in RESULTS)}/{len(RESULTS)} passed")
sys.exit(0 if all(ok for _, ok, _ in RESULTS) else 1)
