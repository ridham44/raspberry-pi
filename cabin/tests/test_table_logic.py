"""Logic tests for table_monitor.py with synthetic detections (no camera, no model).

They check the decision logic only: zones, person-to-table relation, state rules, smoothing,
flicker and gap handling, blocked / dark camera. Vision accuracy needs real footage (replay tool).
Run:  python tests/test_table_logic.py
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import table_monitor as TM  # noqa: E402

W, H = 960, 720
ZONE = [[0.30, 0.45], [0.70, 0.45], [0.75, 0.80], [0.25, 0.80]]       # table in the middle-bottom
rng = np.random.default_rng(1)
SCENE = (rng.integers(60, 200, (H, W, 3))).astype(np.uint8)           # textured, visible table
DARK = np.full((H, W, 3), 10, np.uint8)
BLOCKED = np.full((H, W, 3), 128, np.uint8)


def obj(label, conf=0.7, cx=0.5, cy=0.6, s=0.05):
    return {"label": label, "conf": conf, "box": [(cx - s) * W, (cy - s) * H, (cx + s) * W, (cy + s) * H]}


def person(pid=1, posture="sitting", cx=0.5, wrist_on_table=True, far=False):
    if far:
        cx = 0.05
    x1, x2, y1, y2 = (cx - 0.08) * W, (cx + 0.08) * W, 0.15 * H, 0.75 * H
    k = np.zeros((17, 2), np.float32); kc = np.zeros(17, np.float32)
    k[11] = k[12] = [(x1 + x2) / 2, 0.47 * H]; kc[11] = kc[12] = 0.9
    k[5] = [x1 + 10, 0.25 * H]; k[6] = [x2 - 10, 0.25 * H]; kc[5] = kc[6] = 0.9        # shoulders                   # hips at table edge
    wy = 0.6 * H if wrist_on_table else 0.35 * H
    k[9] = [cx * W - 20, wy]; k[10] = [cx * W + 20, wy]; kc[9] = kc[10] = 0.9
    return {"id": pid, "box": [x1, y1, x2, y2], "kps": k, "kconf": kc, "posture": posture, "conf": 0.9}


def make(**rules):
    events = []
    m = TM.TableMonitor({"tables": [{"id": "table_1", "zone": ZONE}], "rules": rules}, events.append)
    return m, events


def run(m, seconds, objects=(), people=(), frame=SCENE, t0=0.0, step=0.5):
    t, out = t0, None
    while t < t0 + seconds:
        out = m.update(frame, list(objects), list(people), t)[0]
        t += step
    return out, t


RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))


# 1 empty table
m, _ = make(); s, t = run(m, 10)
check("1 empty table -> EMPTY_TABLE", s["state"] == "EMPTY_TABLE", s["state"])

# 2 food, nobody
m, _ = make(); s, t = run(m, 10, [obj("donut"), obj("sandwich", cx=0.6)])
check("2 food no person -> FOOD_PRESENT_NO_PERSON", s["state"] == "FOOD_PRESENT_NO_PERSON", s["state"])

# 3 person sitting, no food
m, _ = make(); s, t = run(m, 10, [], [person()])
check("3 person sitting no food -> PERSON_PRESENT_NO_FOOD", s["state"] == "PERSON_PRESENT_NO_FOOD", s["state"])

# 4 person + food
m, _ = make(); s, t = run(m, 10, [obj("pizza")], [person()])
check("4 person + food -> PERSON_AND_FOOD_PRESENT", s["state"] == "PERSON_AND_FOOD_PRESENT", s["state"])

# 5 two people
m, _ = make(); s, t = run(m, 10, [], [person(1, cx=0.38), person(2, cx=0.62)])
check("5 two people -> person_count 2", s["state"] == "PERSON_PRESENT_NO_FOOD" and s["person_count"] == 2,
      f"{s['state']} count={s['person_count']}")

# 6 food + two people
m, _ = make(); s, t = run(m, 10, [obj("cake")], [person(1, cx=0.38), person(2, cx=0.62)])
check("6 food + two people", s["state"] == "PERSON_AND_FOOD_PRESENT" and s["person_count"] == 2, s["state"])

# 7 laptop / 8 phone, no food
for n, lab in (("7", "laptop"), ("8", "cell phone")):
    m, _ = make(); s, t = run(m, 10, [obj(lab)])
    check(f"{n} {lab} only -> TABLE_OCCUPIED_NO_FOOD", s["state"] == "TABLE_OCCUPIED_NO_FOOD", s["state"])

# 9 food + laptop
m, _ = make(); s, t = run(m, 10, [obj("sandwich"), obj("laptop", cx=0.62)])
check("9 food + laptop -> FOOD_PRESENT, laptop listed", s["state"] == "FOOD_PRESENT_NO_PERSON"
      and "laptop" in s["other_objects"], f"{s['state']} {s['other_objects']}")

# 10 chair nearby is ignored
m, _ = make(); s, t = run(m, 10, [obj("chair", cx=0.5, cy=0.7)])
check("10 chair near table -> still EMPTY_TABLE", s["state"] == "EMPTY_TABLE", s["state"])

# 11 standing next to table, not touching
m, _ = make(); s, t = run(m, 10, [], [person(posture="standing", wrist_on_table=False)])
check("11 standing near, not interacting -> not counted", s["state"] == "EMPTY_TABLE"
      and any(p["relation"] == "standing_near" for p in s["people_near"]), s["state"])

# 11b person far away in the frame
m, _ = make(); s, t = run(m, 10, [], [person(far=True)])
check("11b person elsewhere in frame -> EMPTY_TABLE", s["state"] == "EMPTY_TABLE", s["state"])

# 12 person leaves, food remains
m, ev = make(); s, t = run(m, 10, [obj("donut")], [person()])
s, t = run(m, 15, [obj("donut")], [], t0=t)
check("12 person leaves, food stays -> FOOD_PRESENT_NO_PERSON + 'person left'",
      s["state"] == "FOOD_PRESENT_NO_PERSON" and any("person left" in e["notes"] for e in ev), s["state"])

# 13 food placed / 14 food removed
m, ev = make(); s, t = run(m, 10)
s, t = run(m, 10, [obj("apple")], t0=t)
check("13 food placed -> 'food detected' event", s["state"] == "FOOD_PRESENT_NO_PERSON"
      and any("food detected" in e["notes"] for e in ev), s["state"])
s, t = run(m, 15, t0=t)
check("14 food removed -> EMPTY_TABLE + 'food removed'", s["state"] == "EMPTY_TABLE"
      and any("food removed" in e["notes"] for e in ev), s["state"])

# 15 table hidden by a person standing over it
big = person(posture="standing", wrist_on_table=False); big["box"] = [0.2 * W, 0.1 * H, 0.8 * W, 0.95 * H]
big["kps"][5] = [0.22 * W, 0.42 * H]; big["kps"][6] = [0.78 * W, 0.42 * H]        # broad body leaning over the table
big["kps"][11] = [0.27 * W, 0.85 * H]; big["kps"][12] = [0.73 * W, 0.85 * H]
big["kconf"][5] = big["kconf"][6] = big["kconf"][11] = big["kconf"][12] = 0.9
m, _ = make(); s, t = run(m, 10, [], [big])
check("15 table mostly hidden -> SCENE_UNCERTAIN", s["state"] == "SCENE_UNCERTAIN",
      f"{s['state']} {s['visibility_issues']}")

# 16 camera blocked / 17 too dark: never EMPTY
m, _ = make(); s, t = run(m, 10, frame=BLOCKED)
check("16 camera blocked -> SCENE_UNCERTAIN", s["state"] == "SCENE_UNCERTAIN", f"{s['state']} {s['visibility_issues']}")
m, _ = make(); s, t = run(m, 10, frame=DARK)
check("17 too dark -> SCENE_UNCERTAIN", s["state"] == "SCENE_UNCERTAIN", f"{s['state']} {s['visibility_issues']}")

# 19 multiple food items listed
m, _ = make(); s, t = run(m, 10, [obj("donut", cx=0.4), obj("cake", cx=0.5), obj("banana", cx=0.6),
                                   obj("sandwich", cx=0.45, cy=0.7), obj("apple", cx=0.6, cy=0.7)])
check("19 five food items all listed", len(s["food_items"]) == 5, s["food_items"])

# plate / bowl / cup alone is NOT food
m, _ = make(); s, t = run(m, 10, [obj("bowl"), obj("cup", cx=0.6), obj("plate", cx=0.4)])
check("empty plate/bowl/cup -> TABLE_OCCUPIED_NO_FOOD (not food)", s["state"] == "TABLE_OCCUPIED_NO_FOOD", s["state"])

# low-confidence food ignored
m, _ = make(); s, t = run(m, 10, [obj("donut", conf=0.2)])
check("food below confidence threshold ignored", s["state"] == "EMPTY_TABLE", s["state"])

# food outside the table zone ignored
m, _ = make(); s, t = run(m, 10, [obj("pizza", cx=0.1, cy=0.2)])
check("food outside table zone ignored", s["state"] == "EMPTY_TABLE", s["state"])

# one-frame flicker does not change the state
m, ev = make(); s, t = run(m, 10)
s, t = run(m, 0.5, [obj("donut")], t0=t)
s, t = run(m, 10, t0=t)
check("single-frame food flicker ignored", s["state"] == "EMPTY_TABLE" and not ev[1:], [e["to"] for e in ev])

# missed detections (every 3rd frame lost) keep the state
m, ev = make(); s, t = run(m, 10, [obj("donut")])
n0 = len(ev)
for i in range(30):
    s = m.update(SCENE, [] if i % 3 == 0 else [obj("donut")], [], t)[0]; t += 0.5
check("intermittent misses do not flip FOOD state", s["state"] == "FOOD_PRESENT_NO_PERSON" and len(ev) == n0, s["state"])

# no rapid switching: alternating evidence each frame
m, ev = make(); s, t = run(m, 10)
for i in range(40):
    s = m.update(SCENE, [obj("laptop")] if i % 2 else [], [], t)[0]; t += 0.5
check("alternating evidence -> at most one switch", len(ev) <= 2, [e["to"] for e in ev])

# analysis stalls (camera error) -> uncertain, never empty
m, _ = make(); s, t = run(m, 10)
m.stale(t + 30)
check("stalled analysis -> SCENE_UNCERTAIN", m.tables[0].state == "SCENE_UNCERTAIN", m.tables[0].state)

# unknown object vs empty reference -> uncertain (not empty)
m, _ = make(); run(m, 5)
m.tables[0].set_reference(SCENE)
changed = SCENE.copy(); changed[int(0.55 * H):int(0.75 * H), int(0.4 * W):int(0.6 * W)] = 240
s, t = run(m, 10, frame=changed, t0=20)
check("unrecognised thing on table -> SCENE_UNCERTAIN", s["state"] == "SCENE_UNCERTAIN",
      f"{s['state']} change={s['change_vs_empty']}")


# unclear view from the very start must never show EMPTY, not even briefly
m, ev = make()
seen_states = set()
t = 0.0
for i in range(30):
    seen_states.add(m.update(BLOCKED, [], [], t)[0]["state"]); t += 0.5
check("blocked from start -> never EMPTY_TABLE at any moment", "EMPTY_TABLE" not in seen_states, sorted(seen_states))

# clear view must last confirm_s before EMPTY is allowed
m, _ = make()
s = m.update(SCENE, [], [], 0.0)[0]
s2, _ = run(m, 1.0, t0=0.5)
check("EMPTY not shown before the view was clear long enough", s2["state"] != "EMPTY_TABLE", s2["state"])


# slow Pi: one update every 5 s (YOLOE + identity running) must still reach a state
m, _ = make(); s, t = run(m, 40, step=5.0)
check("slow updates (every 5 s) -> EMPTY_TABLE reached", s["state"] == "EMPTY_TABLE", s["state"])
m, _ = make(); s, t = run(m, 40, [obj("donut")], step=5.0)
check("slow updates (every 5 s) -> FOOD_PRESENT reached", s["state"] == "FOOD_PRESENT_NO_PERSON", s["state"])
m, ev = make(); s, t = run(m, 40, step=5.0)
s, t = run(m, 5, [obj("donut")], t0=t, step=5.0)
s, t = run(m, 40, t0=t, step=5.0)
check("slow updates: one-frame food blip still ignored", s["state"] == "EMPTY_TABLE" and not any(e["to"] == "FOOD_PRESENT_NO_PERSON" for e in ev), [e["to"] for e in ev])


# false person (dark stool taken for a person): weak, scattered pose points -> not at the table
ghost = person()
ghost["kconf"] = np.full(17, 0.2, np.float32); ghost["kconf"][9] = 0.5                # only one point clear
m, _ = make(); s, t = run(m, 10, [], [ghost])
check("false person with no clear head/shoulders/hips -> not counted", s["state"] == "EMPTY_TABLE" and s["person_count"] == 0,
      f"{s['state']} {s['people_near']}")
real = person(); real["kconf"][0] = real["kconf"][5] = real["kconf"][6] = 0.9
m, _ = make(); s, t = run(m, 10, [], [real])
check("real person with clear shoulders/hips -> counted", s["state"] == "PERSON_PRESENT_NO_FOOD", s["state"])


# camera above the table: only knees + ankles visible, clear and in pairs -> real person
legs = person()
legs["kconf"] = np.zeros(17, np.float32)
for i, c in ((13, 0.62), (14, 0.47), (15, 0.69), (16, 0.61)): legs["kconf"][i] = c
legs["kps"][13] = [0.45 * W, 0.55 * H]; legs["kps"][14] = [0.55 * W, 0.55 * H]
legs["kps"][15] = [0.45 * W, 0.75 * H]; legs["kps"][16] = [0.55 * W, 0.75 * H]
m, _ = make(); s, t = run(m, 10, [], [legs])
check("legs-only person (top-down camera) still counted", s["person_count"] == 1, f"{s['state']} {s['people_near']}")


# standing / leaning back right at the table for a long time (talking, posture misread) -> counts after 15 s
m, _ = make(); s, t = run(m, 30, [], [person(posture="standing", wrist_on_table=False)])
check("standing right at the table > 15 s -> counted as at the table", s["state"] == "PERSON_PRESENT_NO_FOOD", s["state"])


# camera knocked away (view changes completely) -> never EMPTY, 'camera moved'
m, _ = make(); s, t = run(m, 10)                                   # zone drawn on SCENE, settled on EMPTY
other = np.ascontiguousarray(np.rot90(SCENE, 2))                    # a completely different view
s, t = run(m, 15, frame=other, t0=t)
check("camera moved -> SCENE_UNCERTAIN with 'camera moved'", s["state"] == "SCENE_UNCERTAIN" and s["camera_moved"]
      and any("camera moved" in x for x in s["visibility_issues"]), (s["state"], s["visibility_issues"]))
s, t = run(m, 15, t0=t)                                            # camera put back
check("camera put back -> normal again", s["state"] == "EMPTY_TABLE" and not s["camera_moved"], s["state"])


# restart while the camera is knocked away: the saved view is reloaded, so it still says 'camera moved'
import tempfile
with tempfile.TemporaryDirectory() as dref:
    cfg = {"tables": [{"id": "table_1", "zone": ZONE}], "rules": {"store_dir": dref}}
    m = TM.TableMonitor(cfg); s, t = run(m, 10)                         # zone drawn on SCENE (view saved)
    m2 = TM.TableMonitor(cfg)                                           # 'restart'
    s, t = run(m2, 15, frame=other, t0=t)                               # camera now points elsewhere
    check("restart with camera moved -> still 'camera moved' (saved view reloaded)", s["camera_moved"], s["state"])

# output structure
keys = {"table_id", "state", "person_present", "food_present", "food_items", "person_count", "other_objects",
        "confidence", "last_updated"}
check("output has all spec fields", keys <= set(s), sorted(keys - set(s)))

w = max(len(n) for n, _, _ in RESULTS)
for n, ok, d in RESULTS:
    print(f"{'PASS' if ok else 'FAIL'}  {n:<{w}}  {'' if ok else d}")
print(f"\n{sum(ok for _, ok, _ in RESULTS)}/{len(RESULTS)} passed")
sys.exit(0 if all(ok for _, ok, _ in RESULTS) else 1)
