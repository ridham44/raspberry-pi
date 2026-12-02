"""Meal tests: start at the first eating action, finish after 5 min without one (finish time = last bite).
Synthetic detections, simulated time. Run:  python tests/test_meals.py
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import table_monitor as TM  # noqa: E402

W, H = 960, 720
ZONE = [[0.30, 0.45], [0.70, 0.45], [0.75, 0.80], [0.25, 0.80]]
SCENE = np.random.default_rng(1).integers(60, 200, (H, W, 3)).astype(np.uint8)
FOOD = [{"label": "sandwich", "conf": 0.8, "box": [0.45 * W, 0.55 * H, 0.55 * W, 0.65 * H]}]
RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))


def sitter(tid=1, no=1, eating=False, hint=False, cx=0.5):
    x1, x2 = (cx - 0.08) * W, (cx + 0.08) * W
    k = np.zeros((17, 2), np.float32); kc = np.zeros(17, np.float32)
    k[11] = k[12] = [(x1 + x2) / 2, 0.47 * H]; kc[11] = kc[12] = 0.9
    k[5] = [x1 + 10, 0.25 * H]; k[6] = [x2 - 10, 0.25 * H]; kc[5] = kc[6] = 0.9        # shoulders
    k[9] = [cx * W - 20, 0.6 * H]; k[10] = [cx * W + 20, 0.6 * H]; kc[9] = kc[10] = 0.9
    return {"id": tid, "person_no": no, "box": [x1, 0.15 * H, x2, 0.75 * H], "kps": k, "kconf": kc,
            "posture": "sitting", "conf": 0.9, "eating": eating, "eating_hint": hint}


def run(m, secs, people_fn, t0, objects=FOOD, step=2.0):
    t, s = t0, None
    while t < t0 + secs:
        s = m.update(SCENE, objects, people_fn(t), t)[0]; t += step
    return s, t


def row(s, name="Person 1"):
    return next((r for r in s["seated"] if r["person"] == name), None)


def new():
    ev = []
    return TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]}, ev.append), ev


# 1 first eating action starts the meal
m, ev = new()
s, t = run(m, 20, lambda t: [sitter()], 0)
check("sitting with food but no eating action -> no meal yet", row(s)["meal"] is None, row(s))
s, t = run(m, 4, lambda t: [sitter(eating=True)], t)
r = row(s)
check("first eating action -> meal started, eating_now", r["meal"] and r["meal"]["status"] == "eating" and r["eating_now"], r)
check("'started eating' event logged", any("started eating" in n for e in ev for n in e["notes"]), [e["notes"] for e in ev])

# 2 pauses shorter than 5 min keep the same meal; bites counted
s, t = run(m, 120, lambda t: [sitter()], t)                       # 2 min chewing / talking
s, t = run(m, 4, lambda t: [sitter(eating=True)], t)               # another bite
s, t = run(m, 200, lambda t: [sitter()], t)                        # 3 min 20 s pause
s, t = run(m, 4, lambda t: [sitter(eating=True)], t)
r = row(s)
check("pauses < 5 min -> still one meal", r["meals_today"] == 1 and r["meal"]["status"] == "eating", r)
check("bites counted (3 eating moments)", r["meal"]["bites"] == 3, r["meal"])
last_bite = r["meal"]["last_bite"]

# 3 five minutes without eating -> finished, end = last bite
s, t = run(m, 290, lambda t: [sitter()], t)
r = row(s)
check("4 min 50 s after last bite -> not finished yet", r["meal"]["status"] != "finished" and r["meal"]["finishes_in_s"] <= 12, r["meal"])
s, t = run(m, 20, lambda t: [sitter()], t)
r = row(s)
check("5 min after last bite -> meal finished", r["meal"]["status"] == "finished" and not r["eating_now"], r["meal"])
check("finish time = last bite (not detection time)", r["meal"]["finished"] == last_bite, (r["meal"]["finished"], last_bite))
check("'finished eating' event logged", any("finished eating" in n for e in ev for n in e["notes"]), [e["notes"] for e in ev])
check("meal duration ~ first to last bite (~5.5 min)", 320 <= r["meal"]["duration_s"] <= 340, r["meal"]["duration_s"])

# 4 eating again after finishing -> second meal
s, t = run(m, 4, lambda t: [sitter(eating=True)], t)
r = row(s)
check("eating after finish -> meal 2", r["meals_today"] == 2 and r["meal"]["status"] == "eating", r)

# 5 hand-to-mouth without food on the table does NOT start a meal
m, ev = new()
s, t = run(m, 30, lambda t: [sitter(hint=True)], 0, objects=[])
check("hand-to-mouth, no food on table -> no meal (touching face / yawning)", row(s)["meal"] is None, row(s))
# ...but with food on the table it does
s, t = run(m, 10, lambda t: [sitter(hint=True)], t, objects=FOOD)
check("hand-to-mouth with food on table -> meal started", row(s)["meal"] and row(s)["meal"]["status"] == "eating", row(s))

# 6 person leaves the table mid-meal and does not return -> finished 5 min after last bite
m, ev = new()
s, t = run(m, 6, lambda t: [sitter(eating=True)], 0)
s, t = run(m, 320, lambda t: [], t)
r = row(s)
check("left mid-meal, gone 5 min -> meal finished", r["meal"]["status"] == "finished" and not r["seated_now"], r)

# 7 left briefly and came back eating -> same meal
m, ev = new()
s, t = run(m, 6, lambda t: [sitter(eating=True)], 0)
s, t = run(m, 90, lambda t: [], t)
s, t = run(m, 6, lambda t: [sitter(tid=9, eating=True)], t)        # new track id, same Person 1
r = row(s)
check("away 90 s, back eating -> same meal", r["meals_today"] == 1 and r["meal"]["status"] == "eating", r)

# 8 two people eating independently
m, ev = new()
s, t = run(m, 6, lambda t: [sitter(1, 1, eating=True, cx=0.4), sitter(2, 2, cx=0.6)], 0)
check("two people: only the eater has a meal", row(s, "Person 1")["eating_now"] and row(s, "Person 2")["meal"] is None,
      s["seated"])
check("eating_count = 1", s["eating_count"] == 1, s["eating_count"])

# 9 meal moves with the person when an unidentified track gets identified
m, ev = new()
s, t = run(m, 6, lambda t: [sitter(tid=5, no=None, eating=True)], 0)
s, t = run(m, 6, lambda t: [sitter(tid=5, no=4, eating=True)], t)
r = row(s, "Person 4")
check("meal carried over when track is identified", r and r["meals_today"] == 1 and len(s["seated"]) == 1, s["seated"])

# 10 the 5-minute rule is a setting
m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}], "rules": {"eat_finish_s": 60}})
s, t = run(m, 6, lambda t: [sitter(eating=True)], 0)
s, t = run(m, 70, lambda t: [sitter()], t)
check("eat_finish_s setting respected (60 s)", row(s)["meal"]["status"] == "finished", row(s)["meal"])


# person ate, then left; only an EMPTY plate stays -> not 'food present'
PLATE = [{"label": "plate", "conf": 0.8, "box": [0.40 * W, 0.55 * H, 0.60 * W, 0.70 * H]}]
EMPTY_SCENE = np.full((H, W, 3), 120, np.uint8); EMPTY_SCENE[::7, :] = 160          # plain plate, no colour
m = TM.TableMonitor({"tables": [{"id": "t1", "zone": ZONE}]})
t = 0.0
for i in range(10): s = m.update(EMPTY_SCENE, PLATE, [sitter(eating=True)], t)[0]; t += 2
for i in range(15): s = m.update(EMPTY_SCENE, PLATE, [], t)[0]; t += 2
check("ate then left, empty plate stays -> NOT food present", not s["food_present"], (s["state"], s["food_items"]))

w = max(len(n) for n, _, _ in RESULTS)
for n, ok, d in RESULTS:
    print(f"{'PASS' if ok else 'FAIL'}  {n:<{w}}  {'' if ok else d}")
print(f"\n{sum(ok for _, ok, _ in RESULTS)}/{len(RESULTS)} passed")
sys.exit(0 if all(ok for _, ok, _ in RESULTS) else 1)
