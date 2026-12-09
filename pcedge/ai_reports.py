"""AI reports on team behaviour, made from the live camera analysis on this PC.

What it does
  1. Every 20 s it reads what each AI camera currently sees (people, posture, activity, talking, objects) from the
     local camera servers. Only these text facts are kept, in pcedge/reports/samples-YYYY-MM-DD.jsonl. No pictures.
  2. Every hour in office time (reports at 11:00 ... 18:00 cover 10:00-18:00), or when someone presses
     "Generate now" on the website, it turns the last hour (or the day so far) into TEAM-LEVEL numbers per room and asks an AI model (OpenRouter) for an
     organisational-behaviour report.
  3. The report is stored in the private Supabase Storage bucket "ai-reports"; the website's AI reports page reads it.

Privacy: only room/team totals and percentages go to the AI. No person numbers, no images, no names, no scores
for individuals. Keys come from the project .env (OPENROUTER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).

    cabin\\.venv\\Scripts\\python.exe pcedge\\ai_reports.py            (start.ps1 starts it)
    cabin\\.venv\\Scripts\\python.exe pcedge\\ai_reports.py --now      (one report of the last hour, then exit)
"""
import argparse
import collections
import datetime as dt
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import yaml

PC = Path(__file__).resolve().parent
R = PC.parent
DATA = PC / "reports"
DATA.mkdir(exist_ok=True)
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
BUCKET = "ai-reports"
SAMPLE_S = 20
log = logging.getLogger("ai-reports")


def read_env():
    out = {}
    for line in (R / ".env").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip("\"'")
    return out


ENV = read_env()
MODEL = ENV.get("OPENROUTER_MODEL") or "anthropic/claude-sonnet-5.5"


# ------------------------------------------------------------------ Supabase Storage (service key, server side only)
def _sb(method, path, body=None, ctype="application/json", extra=None):
    url = ENV["SUPABASE_URL"].rstrip("/") + "/storage/v1/" + path
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    h = {"apikey": ENV["SUPABASE_SERVICE_ROLE_KEY"], "Authorization": "Bearer " + ENV["SUPABASE_SERVICE_ROLE_KEY"],
         "Content-Type": ctype, **(extra or {})}
    with urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=h), timeout=30) as r:
        return r.read()


def put_json(name, obj):
    _sb("POST", f"object/{BUCKET}/{name}", json.dumps(obj, ensure_ascii=False).encode("utf-8"),
        extra={"x-upsert": "true", "Cache-Control": "no-cache"})


def get_json(name, default=None):
    try:
        return json.loads(_sb("GET", f"object/{BUCKET}/{name}"))
    except urllib.error.HTTPError as e:
        if e.code in (400, 404):
            return default
        raise


def list_prefix(prefix):
    return json.loads(_sb("POST", f"object/list/{BUCKET}", {"prefix": prefix, "limit": 100,
                                                            "sortBy": {"column": "name", "order": "asc"}}))


def delete(names):
    _sb("DELETE", f"object/{BUCKET}", {"prefixes": names})


# ------------------------------------------------------------------ sampling the live cameras
def cameras():
    cfg = yaml.safe_load((PC / "nvr.yaml").read_text())
    return {c["key"]: c for c in cfg["cameras"]}, cfg.get("port", 8003)


def get(url):
    with urllib.request.urlopen(url, timeout=6) as r:
        return json.loads(r.read())


CATS = [("computer work", ("laptop", "typing", "keyboard", "computer", "monitor", "screen")),
        ("phone", ("phone",)),
        ("conversation", ("talk", "discuss", "meeting", "group")),
        ("eating / drinking", ("eat", "drink")),
        ("reading / writing", ("read", "writ", "book")),
        ("kitchen task", ("microwave", "sink", "fridge"))]


def category(p):
    text = " ".join([str(p.get("doing") or "")] + [str(x) for x in p.get("near") or []]).lower()
    for name, words in CATS:
        if name == "kitchen task" and (p.get("posture") or "?") in ("sitting", "lying"):
            continue                                       # sitting on the floor beside the fridge is not using it
        if any(w in text for w in words):
            return name
    if p.get("talking"):
        return "conversation"
    return "no task detected"


def kitchen_task(p):
    """Which kitchen task (microwave / sink / fridge), for the lunch report's kitchen section. Only when standing or
    bending: people sitting on the floor next to the fridge were counted as 'at fridge' (9 Dec lunch)."""
    if (p.get("posture") or "?") in ("sitting", "lying"):
        return None
    text =" ".join([str(p.get("doing") or "")] + [str(x) for x in p.get("near") or []]).lower()
    return next((k for k in ("microwave", "sink", "fridge") if k in text), None)


def take_sample():
    cams, gport = cameras()
    try:
        ai = [c["key"] for c in get(f"http://127.0.0.1:{gport}/api/cams")["cams"] if c["ai"]]
    except Exception as e:
        log.debug("gateway not reachable: %s", e)
        return []
    now = time.time()
    rows = []
    for key in ai:
        try:
            d = get(f"http://127.0.0.1:{cams[key]['port']}/api/cabin")
        except Exception:
            continue
        if d.get("camera_error"):
            continue
        people = [p for p in d.get("people") or [] if (p.get("seen_ago") or 0) < 10]
        rows.append({"t": round(now), "cam": key, "room": cams[key]["name"], "fps": d.get("fps"),
                     "talk_ok": bool((d.get("modules") or {}).get("face")),
                     "n": int(d.get("in_cabin") or len(people)),
                     "p": [{"no": p.get("person_no"), "post": p.get("posture") or "?", "cat": category(p),
                            "talk": bool(p.get("talking")),
                            **({"kt": k} if (k := kitchen_task(p)) else {})} for p in people],
                     "obj": (d.get("objects") or {}).get("current") or {},
                     **({"tbl": tb} if (tb := table_sample(cams[key]["port"])) else {})})
    return rows


def table_sample(port):
    """Table monitor of a lunch camera (pcedge/slot_overrides.yaml): state, seated, eating, food on the table, and
    each person number's sitting / meal time so far. Stored only in the local sample file; the AI gets team totals."""
    try:
        d = get(f"http://127.0.0.1:{port}/api/tables")
    except Exception:
        return None
    if not d.get("enabled"):
        return None
    out = []
    for t in d.get("tables") or []:
        if not t.get("table_id"):                          # monitor still starting: no reading yet
            continue
        seats = t.get("seated") or []
        out.append({"id": t.get("table_id"), "name": t.get("name"), "state": t.get("state"),
                    "seated": sum(1 for x in seats if x.get("seated_now")), "eating": int(t.get("eating_count") or 0),
                    "food": sorted(set(t.get("food_items") or [])), "related": sorted(set(t.get("food_related") or [])),
                    "seats": [{"no": x.get("person_no"), "s": round(x.get("total_s") or 0), "meals": x.get("meals_today") or 0,
                               "meal_s": round((x.get("meal") or {}).get("duration_s") or 0)} for x in seats]})
    return out


def sample_file(day):
    return DATA / f"samples-{day:%Y-%m-%d}.jsonl"


# ------------------------------------------------------------------ room sensors (pcedge/sensors.yaml)
def sensors():
    try:
        return (yaml.safe_load((PC / "sensors.yaml").read_text(encoding="utf-8")) or {}).get("sensors") or []
    except FileNotFoundError:
        return []


SENSOR_STATE = {}                       # sensor name -> {"ok": bool, "since": t}: log only when it changes


def read_sensors():
    """One reading per sensor: {"t", "room", "sensor", "temp_c", "humidity"}. Failed sensors are skipped."""
    rows, now = [], round(time.time())
    for s in sensors():
        d, ok = {}, False
        for url in s.get("urls") or [s["url"]]:     # first address that answers (IP first: .local names can fail on Windows)
            try:
                d = get(url)
                break
            except Exception:
                d = {}
        try:
            ok = bool(d.get("ok")) and d.get("temp_c") is not None
            if ok:
                rows.append({"t": now, "room": s["room"], "sensor": s["name"], "temp_c": float(d["temp_c"]),
                             "humidity": d.get("humidity")})
        except Exception:
            ok = False
        if SENSOR_STATE.get(s["name"]) != ok:
            SENSOR_STATE[s["name"]] = ok
            (log.info if ok else log.warning)("sensor %s (%s): %s", s["name"], url, "reading" if ok else "no reading")
    return rows


def env_file(day):
    return DATA / f"env-{day:%Y-%m-%d}.jsonl"


def env_stats(t0, t1):
    """Room temperature/humidity for a period: averages, range and 10-minute steps (keyed like the timeline)."""
    rows = load_samples(t0, t1, env_file)
    by_room = collections.defaultdict(list)
    for r in rows:
        by_room[r["room"]].append(r)
    out = {}
    for room, rs in by_room.items():
        rs.sort(key=lambda r: r["t"])
        temps = [r["temp_c"] for r in rs]
        hums = [r["humidity"] for r in rs if r.get("humidity") is not None]
        steps = collections.defaultdict(list)
        for r in rs:
            steps[(r["t"] - t0) // 600].append(r)
        out[room] = {
            "sensor": "DHT11 (about +-2 C)",
            "temp_c_avg": round(sum(temps) / len(temps), 1), "temp_c_min": min(temps), "temp_c_max": max(temps),
            "humidity_avg": round(sum(hums) / len(hums)) if hums else None,
            "now": {"temp_c": rs[-1]["temp_c"], "humidity": rs[-1].get("humidity"),
                    "at": dt.datetime.fromtimestamp(rs[-1]["t"], IST).strftime("%H:%M")},
            "_steps": {b: (round(sum(x["temp_c"] for x in v) / len(v), 1),
                           round(sum(x["humidity"] for x in v if x.get("humidity") is not None)
                                 / max(1, sum(x.get("humidity") is not None for x in v))))
                       for b, v in steps.items()},
        }
    return out


def load_samples(t0, t1, file_for=None):
    file_for = file_for or sample_file
    out, d = [], dt.datetime.fromtimestamp(t0, IST).date()
    while d <= dt.datetime.fromtimestamp(t1, IST).date():
        f = file_for(d)
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                try:
                    s = json.loads(line)
                except ValueError:
                    continue
                if t0 <= s["t"] < t1:
                    out.append(s)
        d += dt.timedelta(days=1)
    return out


# ------------------------------------------------------------------ team-level numbers (all that the AI sees)
def pct(a, b):
    return round(100 * a / b, 1) if b else 0.0


def room_names():
    """Camera key -> (room, view). Cameras named "Development (view 2)" belong to the room "Development":
    several cameras on one room are combined, never added up."""
    try:
        cams, _ = cameras()
    except Exception:
        return {}
    out = {}
    for k, c in cams.items():
        m = re.match(r"^(.*?)\s*\(view (\d+)\)$", c["name"])
        out[k] = (m.group(1), c["name"]) if m else (c["name"], c["name"])
    return out


def table_stats(ss):
    """Team-level summary of each table (lunch cameras): how full, how much eating, what food, sitting and meal times.
    Sitting/meal times are per person number inside the table monitor, but only the distribution leaves this function."""
    tabs = collections.defaultdict(list)
    for x in ss:
        for t in [t for t in x.get("tbl") or [] if t.get("id")]:
            tabs[t["id"]].append(t)
    out = {}
    for tid, ts in tabs.items():
        last = {}
        for t in ts:                                       # latest value per person number (times only grow)
            for z in t["seats"]:
                if z.get("no") is not None:
                    last[z["no"]] = z
        sat = sorted(z["s"] / 60 for z in last.values() if z["s"] >= 60)
        meals = sorted(z["meal_s"] / 60 for z in last.values() if z["meal_s"] >= 60)
        food = collections.Counter(f for t in ts for f in t["food"] + t["related"])
        med = lambda v: round(v[len(v) // 2], 1) if v else None
        out[ts[0]["name"] or tid] = {
            "samples": len(ts),
            "food_on_table_pct": pct(sum(bool(t["food"]) for t in ts), len(ts)),
            "seated_avg": round(sum(t["seated"] for t in ts) / len(ts), 1), "seated_peak": max(t["seated"] for t in ts),
            "eating_people_avg": round(sum(t["eating"] for t in ts) / len(ts), 1),
            "eating_people_peak": max(t["eating"] for t in ts),
            "people_who_sat_1min_plus": len(sat),
            "sitting_minutes": {"median": med(sat), "shortest": round(sat[0], 1) if sat else None,
                                "longest": round(sat[-1], 1) if sat else None},
            "meals_seen": len(meals), "meal_minutes_median": med(meals),
            "items_seen_pct_of_time": {k: pct(v, len(ts)) for k, v in food.most_common(10)},
            "states_pct": {k: pct(v, len(ts)) for k, v in collections.Counter(t["state"] for t in ts).most_common()},
        }
    return out


def _mmss(s):
    s = int(round(s))
    return f"{s // 60} min {s % 60:02d} s" if s >= 60 else f"{s} s"


def _mins(s):
    """Rounded minutes for people-facing text: 'about 10 min' reads better than '9 min 49 s' for an estimate."""
    m = s / 60
    return "under 1 min" if m < 1 else f"about {round(m)} min"


def _spans(times, join_s=300):
    """Sorted timestamps -> [[first, last], ...], joining points less than join_s apart."""
    out = []
    for t in sorted(times):
        if out and t - out[-1][1] <= join_s:
            out[-1][1] = t
        else:
            out.append([t, t])
    return out


def _overlap(a0, a1, spans):
    return sum(max(0, min(a1, b1) - max(a0, b0)) for b0, b1 in spans)


DISH_WORDS = ("plate", "bowl", "tiffin", "lunch box", "roti", "rice", "food")


def _clean_item(x):
    x = x.replace("food on plate", "food on a plate").replace("food on bowl", "food in a bowl")
    return x


def table_detail(ss, t0, t1):
    """Data section for lunch / Conference reports (asked for by the user, 9 Dec), built from the recorded numbers
    (samples + the camera's table_events CSV), not written by the AI. Returns (markdown, {room: team summary}).

    Meal time per person = time that person sat at the table WHILE food was on it (an estimate the data supports).
    Hand-to-mouth bites are only seen when a hand and the face are both visible to the camera, so they are shown as
    'eating confirmed by camera', never as the meal length. Person numbers are the camera's anonymous ones, never
    names; the team summary that goes to the AI has no person numbers."""
    import csv
    ss = sorted([s for s in ss if any(t.get("id") for t in s.get("tbl") or [])], key=lambda s: s["t"])
    if not ss:
        return "", {}
    hm = lambda t: dt.datetime.fromtimestamp(t, IST).strftime("%H:%M")
    names = room_names()
    out, summary = [], {}
    for cam in sorted({s["cam"] for s in ss}):
        cs = [s for s in ss if s["cam"] == cam]
        room = names.get(cam, (cs[0]["room"],))[0]
        floor = any("floor" in (t.get("id") or "") for s in cs for t in s["tbl"])
        area = "the lunch circle" if floor else "the table"
        # ---- the camera's own event log: eating moments, food seen between samples, people count per minute
        day = dt.datetime.fromtimestamp(t0, IST)
        eat = collections.defaultdict(list)            # person no -> [[start, end|None, bites]]
        food_t, ev_min = [], collections.defaultdict(lambda: {"n": 0, "food": set(), "eat": False})
        f = PC / "slots" / cam / "logs" / f"table_events_{day:%Y%m%d}.csv"
        if f.exists():
            for r in csv.DictReader(f.open(encoding="utf-8", errors="ignore")):
                try:
                    t = dt.datetime.fromisoformat(r["time"]).replace(tzinfo=IST).timestamp()
                except Exception:
                    continue
                notes = r.get("notes") or ""
                m = re.match(r"Person (\d+) finished eating at (\d\d:\d\d:\d\d) \(meal \d+ min, (\d+) bites\)", notes)
                if m and t0 <= t <= t1 + 900:
                    end = dt.datetime.combine(day.date(), dt.time.fromisoformat(m.group(2)), IST).timestamp()
                    ml = [x for x in eat[int(m.group(1))] if x[1] is None and x[0] <= end]
                    if ml:
                        ml[-1][1], ml[-1][2] = end, int(m.group(3))
                if not t0 <= t <= t1:
                    continue
                e = ev_min[hm(t)]
                m = re.match(r"Person (\d+) started eating", notes)
                if m:
                    eat[int(m.group(1))].append([t, None, None])
                    food_t.append(t)
                    e["eat"] = True
                items = [x for x in (r.get("food_items") or "").split("|") if x]
                if items:
                    food_t.append(t)
                    e["food"] |= set(items) | {x for x in (r.get("objects") or "").split("|")
                                               if any(k in x for k in ("plate", "bowl", "tiffin", "cup", "bottle", "lunch box"))}
                try:
                    e["n"] = max(e["n"], int(r.get("person_count") or 0))
                except ValueError:
                    pass
        # camera data gaps (more than 2 minutes without a sample). The first sample after a gap carries the monitor's
        # frozen state from before it (seen 9 Dec: '3 seated' at 14:43 while the event log shows nobody), so it is only
        # used for the seat totals, not for food or the timeline.
        gaps = [(cs[i]["t"], cs[i + 1]["t"]) for i in range(len(cs) - 1) if cs[i + 1]["t"] - cs[i]["t"] > 120]
        lead = (t0, cs[0]["t"]) if cs[0]["t"] - t0 > 120 else None
        tail = (cs[-1]["t"], t1) if t1 - cs[-1]["t"] > 120 else None
        stale = {b for _, b in gaps}
        # ---- samples: food / dishes seen, seat totals per person number
        series = collections.defaultdict(list)        # person no -> [(t, seat seconds)]
        for s in cs:
            tb = [t for t in s["tbl"] if t.get("id")]
            for t in tb:
                for z in t.get("seats") or []:
                    if z.get("no") is not None:
                        series[z["no"]].append((s["t"], z.get("s") or 0))
            if s["t"] in stale:
                continue
            if any(t["food"] or t["eating"] or any(any(k in x for k in DISH_WORDS[:4]) for x in t["related"]) for t in tb):
                food_t.append(s["t"])
        food = []
        for a, b in _spans(food_t):                                # food seen just before and just after a camera
            if food and any(ga - 120 <= food[-1][1] and a <= gb + 120 for ga, gb in gaps):   # outage: it stayed there
                food[-1][1] = b
            else:
                food.append([a, b])
        food = [[a, max(b, a + 30)] for a, b in food]             # a single sighting still means ~one sample of food
        food_s = sum(b - a for a, b in food)
        # ---- per person: sitting span, meal time (seated while food was on the table), bites seen
        people = []
        for no, pts in series.items():
            s_end = max(v for _, v in pts)
            if s_end < 60:
                continue                                           # passing through / a re-numbered short visit
            rising = [t - v for (t, v), (_, pv) in zip(pts, [(0, -1)] + pts[:-1]) if v > pv] or [pts[0][0] - pts[0][1]]
            st = max(min(rising), t0)                              # monitor numbers can lag; earliest is truest
            en = min(st + s_end, t1)
            meal = min(_overlap(st, en, food), s_end)
            in_gap = any(a <= en <= b + 60 for a, b in gaps + ([tail] if tail else []))
            people.append({"no": no, "st": st, "en": en, "sit": s_end, "meal": meal, "open": in_gap,
                           "eat": eat.get(no) or []})
        people.sort(key=lambda p: p["no"])
        short = len([no for no, pts in series.items() if max(v for _, v in pts) < 60])
        # when food was rarely visible (e.g. tiffins on the floor hidden by the circle), meal time falls back to sitting time
        sat_s = sum(p["sit"] for p in people)
        food_hidden = floor and sat_s > 0 and sum(p["meal"] for p in people) < 0.25 * sat_s
        for p in people:
            if food_hidden:
                p["meal"] = p["sit"]
        rows = []
        for i, p in enumerate(people, 1):
            bites = sum(b or 0 for *_, b in p["eat"])
            if p["eat"]:
                e0 = min(x[0] for x in p["eat"])
                e1 = max((x[1] or x[0]) for x in p["eat"])
                conf = (f"Yes, at {hm(e0)}" if bites <= 1 or e1 - e0 < 60 else f"Yes, {hm(e0)}–{hm(e1)} ({bites} times)")
            elif p["meal"] >= 60:
                conf = "Not visible from this camera angle"
            else:
                conf = "–"
            end = hm(p["en"]) + (" or later*" if p["open"] else "")
            rows.append(f"| Person {p['no']} | {hm(p['st'])}–{end} | {_mins(p['sit'])} | "
                        f"{_mins(p['meal']) if p['meal'] >= 30 else 'no food seen'} | {conf} |")
        meals = sorted(p["meal"] / 60 for p in people if p["meal"] >= 60)
        med = round(meals[len(meals) // 2]) if meals else None
        # ---- minute by minute (samples first, the event log for minutes between samples)
        by = collections.defaultdict(list)
        for s in cs:
            if s["t"] not in stale:
                by[hm(s["t"])].append(s)
        tl, miss = [], None
        m0 = dt.datetime.fromtimestamp(t0, IST).replace(second=0, microsecond=0)
        n_min = int((t1 - m0.timestamp()) // 60)
        for k in range(n_min):
            mt = m0 + dt.timedelta(minutes=k)
            key = mt.strftime("%H:%M")
            g, e = by.get(key), ev_min.get(key)
            if not g and not (e and (e["n"] or e["food"] or e["eat"])):
                miss = miss or key
                continue
            if miss:
                last = f"{(mt - dt.timedelta(minutes=1)):%H:%M}"
                tl.append(f"| {miss if miss == last else miss + '–' + last} | – | – | – | no camera data |")
                miss = None
            tb = [t for s in g or [] for t in s["tbl"] if t.get("id")]
            seated = max([t["seated"] for t in tb] + [0])
            if not g and e:
                seated = e["n"]
            items = {x for t in tb for x in t["food"] + t["related"]} | (e["food"] if e else set())
            items = sorted({_clean_item(x) for x in items})
            if "food on a plate" in items and "plate" in items:
                items.remove("plate")
            if "food in a bowl" in items and "bowl" in items:
                items.remove("bowl")
            has_food = _overlap(mt.timestamp(), mt.timestamp() + 60, food) > 0
            eating = any(t["eating"] for t in tb) or bool(e and e["eat"])
            if food_hidden:                                        # food not visible on the floor: describe the circle
                what = ("Lunch circle, " + ("1 person" if seated == 1 else f"{seated} people")) if seated else "Empty"
            else:
                what = ("Meal together" if seated >= 2 and has_food else "Meal, 1 person" if seated == 1 and has_food
                        else "Food on the table, nobody sitting" if has_food else "Sitting, no food" if seated else "Empty")
            tl.append(f"| {key} | {seated} | {'yes' if has_food else 'not visible' if food_hidden else '–'} | {', '.join(items) or '–'} | "
                      f"{what}{' (eating seen)' if eating else ''} |")
        if miss:
            tl.append(f"| {miss}–{(m0 + dt.timedelta(minutes=n_min - 1)):%H:%M} | – | – | – | no camera data |")
        all_gaps = ([lead] if lead else []) + gaps + ([tail] if tail else [])
        gap_txt = ", ".join(f"{hm(a)}–{hm(b)}" for a, b in all_gaps)
        occ = []                                                   # union of everyone's sitting spans
        for a, b in sorted((p["st"], p["en"]) for p in people):
            if occ and a <= occ[-1][1]:
                occ[-1][1] = max(occ[-1][1], b)
            else:
                occ.append([a, b])
        occ_food = sum(b - a for a, b in occ) if food_hidden else sum(_overlap(a, b, food) for a, b in occ)
        # ---- markdown
        out += [f"### {room}: each person",
                f"| Person | At {area} | Sitting time | Meal time (estimate) | Eating confirmed by camera |",
                "|---|---|---|---|---|", *(rows or ["| – | – | – | – | – |"]), "",
                ("**How to read this.** *Meal time* = time the person sat at " + area + " while food was in front of the "
                 "group" + (" (on the floor the tiffins were mostly hidden from the camera, so here it is the time sitting "
                            "in the circle during lunch)" if food_hidden else "")
                 + ". *Eating confirmed by camera* = a hand-to-mouth movement was actually seen; it needs the face and "
                 "a hand both facing the camera, so for people sitting with their back or side to it, eating happens but "
                 "cannot be confirmed. Person numbers are the camera's anonymous numbers, not names."
                 + (f" {short} very short visits (under 1 minute, e.g. walking past) are left out." if short else "")
                 + (" \\* The person was still there when camera data stopped, so the real time is longer." if any(p["open"] for p in people) else "")),
                "",
                f"### {room}: food and the table",
                "| Measure | Value |", "|---|---|",
                f"| Food on {area} | " + (", ".join(f"{hm(a)}–{hm(b)}" for a, b in food) + f" ({_mins(food_s)})" if food
                                         else "not visible to the camera (tiffins hidden inside the circle)" if floor else "not seen") + " |",
                f"| People who {'sat in the circle' if food_hidden else 'sat with food'} | {len(meals)} |",
                f"| Typical meal time per person | " + (f"about {med} min (range {round(meals[0])}–{round(meals[-1])} min)" if meals else "–") + " |",
                f"| {area[4:].capitalize()} occupied{'' if food_hidden else ' with food'} | {_mins(occ_food) if occ_food else '–'} |",
                f"| Dishes seen | " + (", ".join(sorted({_clean_item(x) for s in cs for t in s['tbl'] if t.get('id')
                                                            for x in t['food'] + t['related']})) or "–") + " |",
                f"| Camera data missing | {gap_txt or 'none'} |", "",
                f"### {room}: minute by minute",
                f"| Time | People at {area} | Food | Seen on {area} | What was happening |",
                "|---|---|---|---|---|", *tl, ""]
        summary[room] = {
            "people_who_sat_1min_plus": len(people), "people_who_sat_with_food": len(meals),
            "meal_minutes_per_person": {"typical": med, "shortest": round(meals[0]) if meals else None,
                                        "longest": round(meals[-1]) if meals else None},
            "meal_time_method": ("time sitting in the lunch circle (food mostly hidden from the camera)" if food_hidden
                                 else "time seated while food was on the table"),
            "food_on_table": [f"{hm(a)}-{hm(b)}" for a, b in food],
            "people_with_eating_confirmed_by_camera": sum(1 for p in people if p["eat"]),
            "camera_data_missing": [f"{hm(a)}-{hm(b)}" for a, b in all_gaps],
            "note": "Eating is only confirmed by the camera when a face and a hand face it; people with their back to "
                    "the camera eat without being confirmed. Use meal_minutes_per_person as the meal length.",
        }
    return "## Data: people, food and timeline\n\n" + "\n".join(out), summary


def table_detail_md(ss, t0, t1):
    return table_detail(ss, t0, t1)[0]


def lunch_moments(ss):
    """Notable moments of a lunch (team level, with times): first person sitting down, the fullest circle and how long
    it stayed that full, most people eating at once, the liveliest 3 minutes of conversation, the last person
    sitting, and how big the sitting groups were. Only counts and times: no person numbers leave this function."""
    rows = []
    for s in ss:
        tb = [t for t in s.get("tbl") or [] if t.get("id")]
        if tb:
            rows.append((s["t"], sum(t["seated"] for t in tb), sum(t["eating"] for t in tb),
                         sum(p["talk"] for p in s["p"]), len(s["p"])))
    sat = [r for r in rows if r[1] > 0]
    if not sat:
        return None
    hm = lambda t: dt.datetime.fromtimestamp(t, IST).strftime("%H:%M")
    peak = max(r[1] for r in rows)
    out = {"first_sat_down": hm(sat[0][0]), "last_seen_sitting": hm(sat[-1][0]),
           "fullest_circle": {"people_sitting": peak, "first_at": hm(next(r[0] for r in rows if r[1] == peak)),
                              "minutes_at_or_near_fullest": round(sum(r[1] >= max(1, peak - 1) for r in rows) * SAMPLE_S / 60)},
           "group_size_pct_of_sitting_time": {"1 (alone)": pct(sum(r[1] == 1 for r in sat), len(sat)),
                                              "2-3": pct(sum(2 <= r[1] <= 3 for r in sat), len(sat)),
                                              "4+": pct(sum(r[1] >= 4 for r in sat), len(sat))}}
    ep = max(r[2] for r in rows)
    if ep:
        out["most_eating_at_once"] = {"people": ep, "at": hm(next(r[0] for r in rows if r[2] == ep))}
    win, best = max(3, round(180 / SAMPLE_S)), None                    # liveliest 3 minutes (avg 2+ people in view)
    for i in range(len(rows) - win + 1):
        w = rows[i:i + win]
        n, talk = sum(r[4] for r in w), sum(r[3] for r in w)
        if n >= 2 * win and (best is None or talk / n > best[0]):
            best = (talk / n, w[0][0], n / win)
    if best and best[0] > 0:
        out["liveliest_conversation"] = {"from": hm(best[1]), "talking_pct": round(100 * best[0]),
                                         "people_avg": round(best[2], 1)}
    return out


def aggregate(samples, t0, t1):
    names = room_names()
    env = env_stats(t0, t1)
    rooms = collections.defaultdict(list)
    for s in samples:
        rooms[names.get(s["cam"], (s["room"],))[0]].append(s)
    out = {}
    for room, ss in sorted(rooms.items()):
        ss.sort(key=lambda s: s["t"])
        views = sorted({names.get(s["cam"], (room, s["room"]))[1] for s in ss})
        obs = [p for s in ss for p in s["p"]]
        # one moment = one 20-second sample slot; with several views of one room the head-count is the
        # LARGEST view at that moment (the same people are seen from both sides), objects likewise
        slots = collections.defaultdict(list)
        for s in ss:
            slots[s["t"] // SAMPLE_S].append(s)
        moments = []
        for k in sorted(slots):
            g = slots[k]
            objs_m = collections.Counter()
            for s in g:
                for o, v in s["obj"].items():
                    objs_m[o] = max(objs_m[o], v)
            moments.append({"t": k * SAMPLE_S, "n": max(s["n"] for s in g), "obj": objs_m,
                            "standing": max(sum(p["post"] == "standing" for p in s["p"]) for s in g)})
        n = [m["n"] for m in moments]
        post, cat = collections.Counter(p["post"] for p in obs), collections.Counter(p["cat"] for p in obs)
        buckets, mb = collections.defaultdict(list), collections.defaultdict(list)
        for s in ss:
            buckets[(s["t"] - t0) // 600].append(s)                       # 10-minute steps
        for m in moments:
            mb[(m["t"] - t0) // 600].append(m)
        timeline = []
        by_t = collections.defaultdict(collections.Counter)      # whole degrees C -> team totals in those 10-min steps
        for b, bs in sorted(buckets.items()):
            bo = [p for s in bs for p in s["p"]]
            bc = collections.Counter(p["cat"] for p in bo)
            top = bc.most_common(1)
            bm = mb.get(b) or [{"n": 0}]
            if room in env and b in env[room]["_steps"] and bo:
                acc = by_t[round(env[room]["_steps"][b][0])]
                acc.update({"obs": len(bo), "cw": bc["computer work"], "talk": bc["conversation"],
                            "stand": sum(p["post"] == "standing" for p in bo), "moments": len(mb.get(b) or []),
                            "people": sum(m["n"] for m in mb.get(b) or [])})
            timeline.append({"from": dt.datetime.fromtimestamp(t0 + b * 600, IST).strftime("%H:%M"),
                             "avg_people": round(sum(m["n"] for m in bm) / len(bm), 1),
                             "peak_people": max(m["n"] for m in bm),
                             "standing_pct": pct(sum(p["post"] == "standing" for p in bo), len(bo)),
                             "main_activity": top[0][0] if top else "nobody in view",
                             "activity_pct": {k: pct(v, len(bo)) for k, v in bc.most_common()},
                             **({"temp_c": env[room]["_steps"][b][0], "humidity": env[room]["_steps"][b][1]}
                                if room in env and b in env[room]["_steps"] else {})})
        objs = collections.defaultdict(float)
        for m in moments:
            for k, v in m["obj"].items():
                objs[k] += v / len(moments)
        per_view = collections.defaultdict(set)
        for s in ss:
            for p in s["p"]:
                if p["no"]:
                    per_view[s["cam"]].add(p["no"])
        out[room] = {
            "cameras": views,
            "minutes_observed": round((moments[-1]["t"] - moments[0]["t"] + SAMPLE_S) / 60, 1),
            "samples": len(moments),
            "avg_fps": round(sum(s.get("fps") or 0 for s in ss) / len(ss), 1),
            "people_avg": round(sum(n) / len(n), 1), "people_peak": max(n), "people_min": min(n),
            "room_occupied_pct": pct(sum(x > 0 for x in n), len(n)),
            # person numbers are per camera: the room's estimate is the larger camera's count, not the sum
            "approx_distinct_people": max((len(v) for v in per_view.values()), default=0),
            "posture_pct": {k: pct(v, len(obs)) for k, v in post.most_common()},
            "activity_pct": {k: pct(v, len(obs)) for k, v in cat.most_common()},
            "talking_pct": pct(sum(p["talk"] for p in obs), len(obs)) if any(s.get("talk_ok") for s in ss)
            else "not measured (talking detection is off on this machine)",
            "moments_2plus_standing_pct": pct(sum(m["standing"] >= 2 for m in moments), len(moments)),
            **({"kitchen_tasks_pct_of_people_seen": {k: pct(v, len(obs)) for k, v in
                                                     collections.Counter(p["kt"] for p in obs if p.get("kt")).most_common()}}
               if any(p.get("kt") for p in obs) else {}),
            "objects_avg": {k: round(v, 1) for k, v in sorted(objs.items(), key=lambda x: -x[1]) if v >= 0.3},
            "timeline_10min": timeline,
            **({"tables": table_stats(ss)} if any(x.get("tbl") for x in ss) else {}),
            **({"lunch_moments": lm} if any(x.get("tbl") for x in ss) and (lm := lunch_moments(ss)) else {}),
            **({"environment": {k: v for k, v in env[room].items() if k not in ("_steps", "now")}} if room in env else {}),
            # team work at each room temperature (whole degrees): obs = person-observations, the weight for merging days
            **({"by_temp": {str(T): {"minutes": round(a["moments"] * SAMPLE_S / 60), "obs": a["obs"],
                                     "computer_work_pct": pct(a["cw"], a["obs"]), "conversation_pct": pct(a["talk"], a["obs"]),
                                     "standing_pct": pct(a["stand"], a["obs"]),
                                     "people_avg": round(a["people"] / a["moments"], 1) if a["moments"] else 0}
                                for T, a in sorted(by_t.items())}} if by_t else {}),
        }
    return out


# ------------------------------------------------------------------ the office map (pcedge/office_map.yaml)
MAP_FILE = Path(__file__).resolve().parent / "office_map.yaml"


def office_map():
    """The office map as compact text for the AI (re-read every time, so edits apply without a restart)."""
    try:
        m = yaml.safe_load(MAP_FILE.read_text(encoding="utf-8")) or {}
        sel = MAP_FILE.parent / "ai_selection.json"              # the cameras switched on right now (website toggles)
        if sel.exists():
            try:
                m["ai_cameras_now"] = json.loads(sel.read_text())["cams"]
            except Exception:
                pass
        return json.dumps({k: m[k] for k in ("office", "rooms", "cameras", "ai_cameras_now") if k in m}, ensure_ascii=False)
    except Exception as e:
        log.warning("office map not read: %s", e)
        return ""


# ------------------------------------------------------------------ the AI report
SYSTEM = """You are an organisational-behaviour analyst writing a short report for an office team and its managers.
You receive ONLY team-level numbers produced by computer-vision on CCTV cameras (no video, no names, no individuals).

Rules (must follow):
- Talk about rooms and the team as a whole. Never single out, rank, score or guess about any individual.
- No productivity score for people. Describe patterns of work (focus, collaboration, movement, breaks, space use).
- Be honest about the limits: these are camera estimates (occlusion, people off-camera, posture/activity detection
  errors, a person may be counted twice when they leave and come back). Never invent numbers that are not in the data.
- If there is little data (under ~10 minutes, or very few people), say so and keep the report short.
- Suggestions must be about the environment, schedule or team practices, phrased constructively. Never about
  monitoring or disciplining people.
- Use organisational-behaviour ideas where they genuinely fit (e.g. deep work vs collaboration balance, team
  rhythm and energy across the day, recovery breaks, informal interaction, use of space, social presence), and
  explain them in plain words.

Output format (exactly):
TITLE: <max 10 words>
SUMMARY: <one sentence, max 30 words>
then the report in Markdown with these sections:
## Key takeaways   (3-5 bullets)
## Presence and occupancy
## How the team worked   (focus work, collaboration/conversation, phone, breaks; by room)
## Room comparison   (ONLY when 2+ rooms have data: a small Markdown table, one row per room, columns: avg people,
   peak, computer work %, conversation %, standing/moving %, then 1-2 sentences on what differs and a likely reason
   from the office map. Compare rooms as teams/spaces, never people.)
## Temperature and comfort   (ONLY when a room has 'environment' data: how temperature/humidity moved over the
   period (from the timeline temp_c), whether it was comfortable (roughly 23-26 C and 40-60% humidity), and what
   'by_temp' shows about team computer work / conversation / standing at each temperature, with its minutes.
   Say plainly when there are too few minutes per temperature to conclude anything.)
## Rhythm over time   (use the 10-minute timeline)
## Organisational-behaviour reading
## Suggestions for the team   (2-4 bullets)
## Data quality and limits
Keep the whole report under 580 words."""


LUNCH_SYSTEM = SYSTEM.split("Output format (exactly):")[0] + """This report is about the LUNCH BREAK only. Lunch is
recovery and social time, not work time: never judge how long people ate or talked, and never call it unproductive.
In the KITCHEN the team has no table: people sit together ON THE FLOOR in a circle (the area 'Kitchen floor (lunch
circle)') and eat from their tiffins. There, 'seated' = sitting on the floor in that area (people standing or walking
through are not counted); 'food'/'related' = tiffins, plates, roti, rice, glasses... seen on the floor. 'tables' gives
the monitor of each area (how full, eating, food seen, the spread of sitting and meal minutes). 'lunch_moments' gives
notable moments with times (first to sit, fullest circle, most eating at once, liveliest conversation, group sizes).
'meal_estimate' (per room) is the most reliable eating measure: meal minutes per person = time seated while food
was on the table (or time in the lunch circle when the floor hides the food). Use it for how long people ate. The
table monitor's 'meals_seen' / 'meal_minutes_median' and eating counts only cover moments when a hand-to-mouth movement
faced the camera; people sitting with their back or side to it eat without being seen, so never report a 1-second or
0-minute meal and never say someone did not eat. Mention camera_data_missing once, plainly, in Data quality.
'kitchen task' = at the microwave, sink or fridge. Talking comes from mouth movement and is missed when faces are
turned away from the camera (likely for people with their back to it in a circle), so treat talking % as a minimum.

Output format (exactly):
TITLE: <max 10 words>
SUMMARY: <one sentence, max 30 words>
then Markdown with these sections:
## Key takeaways   (3-5 bullets)
## Lunch at a glance   (a small Markdown table, one row per room: avg people, peak sitting, sitting minutes (median),
   people who ate, typical meal minutes from meal_estimate, talking %)
## Moments of the hour   (3-6 bullets, each starting with the time in bold, from 'lunch_moments' and the timeline:
   e.g. first to sit down, circle fullest, most eating together, liveliest conversation, circle breaking up)
## Sitting and eating   (how many sat down, typical and longest sitting minutes, typical meal length from
   meal_estimate, food and tiffins seen and how often)
## Conversation and togetherness   (talking %, eating alone vs small group vs whole circle, how this changed)
## Kitchen use   (microwave/sink/fridge visits, standing time, likely queues at the microwave)
## Rhythm of the hour   (10-minute timeline: arrivals, peak, leaving)
## Organisational-behaviour reading   (lunch as recovery and social glue; shared vs solo meals; the shared floor
   circle as an informal space; inclusion)
## Suggestions for the team   (2-3 bullets about the space/schedule, e.g. floor mats, microwave queue, timing)
## Data quality and limits
Keep the whole report under 550 words."""


CONFERENCE_SYSTEM = SYSTEM.split("Output format (exactly):")[0] + """This report is about the CONFERENCE ROOM only, over
the period given. The room is used for meetings, calls, lunch at its table and sometimes solo work. 'tables' gives the
table monitor of the conference table (how many sat at it, how long, food / cups / phones on it, meals seen).
Talking comes from mouth movement and is missed when faces are turned away from the camera: treat it as a minimum.
'meal_estimate' (per room) is the most reliable eating measure: meal minutes per person = time seated while food
was on the table (or time in the lunch circle when the floor hides the food). Use it for how long people ate. The
table monitor's 'meals_seen' / 'meal_minutes_median' and eating counts only cover moments when a hand-to-mouth movement
faced the camera; people sitting with their back or side to it eat without being seen, so never report a 1-second or
0-minute meal and never say someone did not eat. Mention camera_data_missing once, plainly, in Data quality.
Never judge a meeting's value or a person; describe how the room was used.

Output format (exactly):
TITLE: <max 10 words>
SUMMARY: <one sentence, max 30 words>
then Markdown with these sections:
## Key takeaways   (3-5 bullets)
## Room use at a glance   (a small Markdown table: minutes observed, room occupied %, avg people, peak, sitting %,
   talking %, people who sat 1 min+, typical meal minutes)
## What the room was used for   (meetings / group talk, lunch or snacks at the table, phone calls, laptop work,
   empty time - with the evidence from the numbers)
## At the table   (sitting minutes, when food was on the table, typical meal minutes per person from meal_estimate,
   food / cups / bottles / phones seen)
## Rhythm   (the 10-minute timeline: when it filled, peaks, when it emptied)
## Organisational-behaviour reading   (shared space use, informal vs formal meetings, recovery)
## Suggestions   (2-3 bullets about the space or booking/scheduling, never about people)
## Data quality and limits
Keep the whole report under 500 words."""


def ask_ai(stats, t0, t1, kind, day_stats):
    window = f"{dt.datetime.fromtimestamp(t0, IST):%d %b %Y %H:%M} to {dt.datetime.fromtimestamp(t1, IST):%H:%M} IST"
    user = (f"Report period: {window} ({kind}).\n"
            f"Activity categories come from pose + objects near each person: 'computer work' = at a laptop/keyboard, "
            f"'no task detected' = present but no recognisable activity. A room listed with several 'cameras' is ONE "
            f"room seen from several angles: its people counts already take the larger view, never the sum.\n"
            f"'environment' and the timeline's temp_c/humidity come from a room sensor (DHT11, about +-2 C). Mention "
            f"comfort when it matters (e.g. above ~27 C or humidity above ~65%), and relate it to team activity only "
            f"cautiously: afternoons are both warmer and the usual post-lunch dip, so one day cannot show cause.\n"
            + (f"Office map (what each camera faces; use it to interpret rooms, e.g. lunch in the Conference room is "
               f"normal):\n{office_map()}\n" if office_map() else "") + "\n"
            + f"Numbers per room for this period:\n{json.dumps(stats, indent=1)}\n\n"
            + (f"For context, the day so far (same format, without timeline):\n{json.dumps(day_stats, indent=1)}\n" if day_stats else ""))
    body = {"model": MODEL, "temperature": 0.3, "max_tokens": 2600 if kind in ("lunch", "conference") else 1600,
            "usage": {"include": True},
            "messages": [{"role": "system", "content": {"lunch": LUNCH_SYSTEM, "conference": CONFERENCE_SYSTEM}.get(kind, SYSTEM)},
                         {"role": "user", "content": user}]}
    req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Authorization": "Bearer " + ENV["OPENROUTER_API_KEY"],
                                          "Content-Type": "application/json", "X-Title": "Team behaviour reports"})
    with urllib.request.urlopen(req, timeout=180) as r:
        res = json.loads(r.read())
    text = res["choices"][0]["message"]["content"].strip()
    title = re.search(r"^TITLE:\s*(.+)$", text, re.M)
    summ = re.search(r"^SUMMARY:\s*(.+)$", text, re.M)
    body_md = re.sub(r"^(TITLE|SUMMARY):.*\n?", "", text, flags=re.M).strip()
    u = res.get("usage") or {}
    return {"title": title.group(1).strip() if title else "Team behaviour report",
            "summary": summ.group(1).strip() if summ else "", "markdown": body_md, "model": res.get("model", MODEL),
            "tokens_in": u.get("prompt_tokens"), "tokens_out": u.get("completion_tokens"), "cost_usd": u.get("cost")}


# ------------------------------------------------------------------ "Ask the AI" (questions from the website)
# Per-person-number answers (Person 77 in Development: minutes on phone, laptop...) are OFF unless
# ASK_PER_PERSON=1 in .env: the study's privacy rules say no individual scores or rankings, and the person
# numbers are pseudonymous, reset daily, and not always reliable (one real person can get several numbers).
PER_PERSON = ENV.get("ASK_PER_PERSON", "0") == "1"

ASK_SYSTEM = """You answer questions about an office team's behaviour, using ONLY the camera-analysis data given
(CCTV computer vision: people counts, posture, activity per room, in 20-second samples). Rules:
- Answer from the data. If the data cannot answer it, say so plainly and say what could answer it.
- "office_map" says which camera faces which room. Several cameras on one room are ONE room (never add them);
  only the cameras in ai_cameras_now measure activity, so other rooms have no activity data.
- Give numbers with their unit and period, and say they are camera estimates (people can be hidden, activity
  misread, one person can get more than one Person number).
- Never guess identities or names. Person numbers are anonymous labels per camera, reset every day.
{person_rule}
- BE BRIEF: at most 70 words in total. One direct sentence that answers, then at most 3 short bullets with the
  key numbers. No headings, no long explanations. Add a limits note only if essential, in under 12 words.
- If individual questions are switched off, say so in ONE short clause, then give the team-level answer.
Write Markdown."""
RULE_TEAM = ("- Individual questions (one person's time, who worked most, rankings) are switched off by the "
             "organisation's privacy settings. Say that politely and answer the team/room-level version instead.")
RULE_PERSON = ("- Per-person-number data is included. You may answer about a Person number, but never rank or judge "
               "people, and remind that numbers can be split or merged by mistake.")


def person_table(samples):
    """Minutes per Person number per room, by activity (only used when ASK_PER_PERSON=1)."""
    t = collections.defaultdict(lambda: collections.Counter())
    for s in samples:
        for p in s["p"]:
            if p["no"]:
                t[(s["room"], p["no"])][p["cat"]] += SAMPLE_S / 60
    return [{"room": r, "person": f"Person {n}", "minutes_seen": round(sum(c.values()), 1),
             **{k: round(v, 1) for k, v in c.most_common()}}
            for (r, n), c in sorted(t.items()) if sum(c.values()) >= 3]


def answer_question(req):
    q = str(req.get("question") or "").strip()[:500]
    qid = str(req.get("id") or int(time.time() * 1000))
    if not re.fullmatch(r"[\w-]{6,40}", qid) or not q:
        return
    now = time.time()
    day0 = dt.datetime.now(IST).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    samples = load_samples(day0, now)
    ctx = {"now": dt.datetime.now(IST).strftime("%d %b %Y %H:%M IST"),
           "office_map": office_map() or "not available",
           "today_by_room": aggregate(samples, day0, now) if samples else "no camera data today",
           "previous_days": {k: v for k, v in sorted((get_json("days.json", {}) or {}).items())[-7:]},
           "recent_reports": [{k: m.get(k) for k in ("from", "to", "title", "summary")} for m in (get_json("index.json", []) or [])[:6]]}
    if PER_PERSON and samples:
        ctx["per_person_today"] = person_table(samples)
    system = ASK_SYSTEM.format(person_rule=RULE_PERSON if PER_PERSON else RULE_TEAM)
    rec = {"id": qid, "question": q, "asked_at": dt.datetime.now(IST).isoformat(timespec="seconds"), "per_person": PER_PERSON}
    try:
        if req.get("lang") == "gu":
            system += "\n- Write the whole answer in Gujarati (ગુજરાતી). Keep numbers and room names as they are."
        answer, cost = chat(system, f"Data:\n{json.dumps(ctx)}\n\nQuestion: {q}", max_tokens=1200)
        rec.update(status="ok", answer=answer, model=MODEL, cost_usd=cost, lang=req.get("lang") or "en")
    except Exception as e:
        rec.update(status="failed", answer=f"The AI service did not answer ({str(e)[:120]}). Please try again.")
    rec["answered_at"] = dt.datetime.now(IST).isoformat(timespec="seconds")
    qa = [x for x in (get_json("qa.json", []) or []) if x.get("id") != qid]
    put_json("qa.json", ([rec] + qa)[:100])
    log.info("answered question %s (%s)", qid, rec["status"])


def chat(system, user, max_tokens=1600, temperature=0.2):
    body = {"model": MODEL, "temperature": temperature, "max_tokens": max_tokens, "usage": {"include": True},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    r = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", data=json.dumps(body).encode(),
                               headers={"Authorization": "Bearer " + ENV["OPENROUTER_API_KEY"],
                                        "Content-Type": "application/json", "X-Title": "Team behaviour reports"})
    with urllib.request.urlopen(r, timeout=180) as resp:
        res = json.loads(resp.read())
    return res["choices"][0]["message"]["content"].strip(), (res.get("usage") or {}).get("cost")


GU_SYSTEM = """Translate the JSON values from English into natural, clear Gujarati (ગુજરાતી) for office managers.
Keep Markdown structure (##, -, **bold**) exactly. Keep numbers, %, times and room names (Development, Operation,
Work desks...) as they are. Return ONLY a JSON object with the same keys: title, summary, markdown."""


def to_gujarati(rep):
    """Gujarati version of a report (title, summary, markdown), or None."""
    src = {k: rep.get(k) or "" for k in ("title", "summary", "markdown")}
    # the long data tables (numbers / times) do not fit in one translated answer: they stay as they are
    src["markdown"], sep, data = src["markdown"].partition("## Data: people, food and timeline")
    text, cost = chat(GU_SYSTEM, json.dumps(src, ensure_ascii=False), max_tokens=8000)
    m = re.search(r"\{.*\}", text, re.S)
    out = json.loads(m.group(0)) if m else None
    if out and all(k in out for k in src):
        out["markdown"] = out["markdown"].rstrip() + ("\n\n" + sep + data if sep else "")
        return {**{k: out[k] for k in src}, "cost_usd": cost}
    return None


def translate_report(rid):
    rep = get_json(f"reports/{rid}.json")
    if not rep or rep.get("gu") or rep.get("status") != "ok":
        return
    rep["gu"] = to_gujarati(rep)
    put_json(f"reports/{rid}.json", rep)
    idx = get_json("index.json", []) or []
    for x in idx:
        if x.get("id") == rid and rep["gu"]:
            x["title_gu"], x["summary_gu"] = rep["gu"]["title"], rep["gu"]["summary"]
    put_json("index.json", idx)
    log.info("report %s translated to Gujarati", rid)


LOCK = threading.Lock()


def make_report(t0, t1, kind, trigger, cams=None):
    """cams: only these cameras' samples (e.g. ["ch07"] for a Conference-room report)."""
    with LOCK:
        samples = load_samples(t0, t1)
        if cams:
            samples = [x for x in samples if x["cam"] in cams]
        rid = (dt.datetime.fromtimestamp(t1, IST).strftime("%Y%m%d-%H%M%S") + (f"-{kind}" if kind in ("lunch", "conference") else "")
               + ("-m" if trigger == "manual" else ""))
        meta = {"id": rid, "created_at": dt.datetime.now(IST).isoformat(timespec="seconds"), "trigger": trigger,
                "kind": kind, "from": dt.datetime.fromtimestamp(t0, IST).isoformat(timespec="minutes"),
                "to": dt.datetime.fromtimestamp(t1, IST).isoformat(timespec="minutes"), "host": "pc"}
        if not samples:
            if trigger != "manual":
                log.info("no camera data %s-%s: no report", meta["from"], meta["to"])
                return None
            rep = {**meta, "status": "no_data", "title": "No camera data for this period",
                   "summary": "No AI camera was running, so there was nothing to analyse.", "markdown": "", "rooms": []}
        else:
            stats = aggregate(samples, t0, t1)
            day0 = dt.datetime.fromtimestamp(t1, IST).replace(hour=0, minute=0, second=0).timestamp()
            day_stats = None
            if kind not in ("today", "lunch", "conference") and t0 - day0 > PERIOD:
                day_stats = {k: {x: y for x, y in v.items() if x != "timeline_10min"}
                             for k, v in aggregate(load_samples(day0, t1), day0, t1).items()}
            extra = ""
            if kind in ("lunch", "conference"):               # per-person / food / timeline data section
                try:
                    extra, meal = table_detail(samples, t0, t1)
                    for room, v in meal.items():               # team-level meal times so the AI text matches the tables
                        if room in stats:
                            stats[room]["meal_estimate"] = v
                except Exception as e:
                    log.warning("detail section failed: %s", e)
            try:
                ai = ask_ai(stats, t0, t1, kind, day_stats)
                rep = {**meta, "status": "ok", **ai, "rooms": sorted(stats), "stats": stats}
                if extra:
                    rep["markdown"] = rep["markdown"].rstrip() + "\n\n" + extra
                try:
                    rep["gu"] = to_gujarati(rep)                         # Gujarati version for the language switch
                except Exception as e:
                    log.warning("Gujarati translation failed: %s", e)
            except Exception as e:
                log.warning("AI request failed: %s", e)
                rep = {**meta, "status": "failed", "title": "Report could not be generated",
                       "summary": f"The AI service did not answer ({str(e)[:120]}).", "markdown": "",
                       "rooms": sorted(stats), "stats": stats}
        (DATA / f"report-{rid}.json").write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
        put_json(f"reports/{rid}.json", rep)
        idx = get_json("index.json", []) or []
        idx = [x for x in idx if x.get("id") != rid]
        idx.insert(0, {**{k: rep.get(k) for k in ("id", "created_at", "trigger", "kind", "from", "to", "status", "title",
                                                  "summary", "rooms", "model", "cost_usd")},
                       "title_gu": (rep.get("gu") or {}).get("title"), "summary_gu": (rep.get("gu") or {}).get("summary")})
        put_json("index.json", idx[:500])
        log.info("report %s: %s (%s)", rid, rep["title"], rep["status"])
        return rep


# ------------------------------------------------------------------ loops
def sampler():
    while True:
        try:
            rows = take_sample()
            if rows:
                with sample_file(dt.datetime.now(IST).date()).open("a", encoding="utf-8") as f:
                    for r in rows:
                        f.write(json.dumps(r) + "\n")
            env = read_sensors()
            if env:
                with env_file(dt.datetime.now(IST).date()).open("a", encoding="utf-8") as f:
                    for r in env:
                        f.write(json.dumps(r) + "\n")
        except Exception as e:
            log.warning("sample: %s", e)
        time.sleep(SAMPLE_S)


def dashboard_loop():
    """Every 2 minutes: today's numbers per room (10-minute steps) and one summary line per day, for the website charts."""
    while True:
        try:
            now = time.time()
            day = dt.datetime.now(IST)
            day0 = day.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
            stats = aggregate(load_samples(day0, now), day0, now)
            env = {r: {k: v for k, v in e.items() if k != "_steps"} for r, e in env_stats(day0, now).items()}
            put_json("today.json", {"date": f"{day:%Y-%m-%d}", "at": day.isoformat(timespec="seconds"), "rooms": stats,
                                    "env": env})
            days = get_json("days.json", {}) or {}
            if stats:
                days[f"{day:%Y-%m-%d}"] = {r: {k: v for k, v in s.items() if k != "timeline_10min"} for r, s in stats.items()}
            put_json("days.json", {k: days[k] for k in sorted(days)[-60:]})
        except Exception as e:
            log.warning("dashboard: %s", e)
        time.sleep(120)


OFFICE = (10, 18)          # office hours: hourly reports at 11:00 ... 18:00, each covering the hour before
PERIOD = 3600


def next_report_time(t):
    """Next full hour inside office time (first report 11:00 for 10-11, last 18:00 for 17-18)."""
    d = dt.datetime.fromtimestamp(t, IST).replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)
    while not (OFFICE[0] < d.hour <= OFFICE[1]):
        d += dt.timedelta(hours=1)
    return d.timestamp()


def requests_loop():
    while True:
        try:
            for o in list_prefix("requests/"):
                name = "requests/" + o["name"]
                req = get_json(name, {}) or {}
                delete([name])
                now = time.time()
                if req.get("type") == "ask":
                    answer_question(req)
                    continue
                if req.get("type") == "translate":
                    translate_report(str(req.get("id") or ""))
                    continue
                if req.get("window") == "lunch":
                    d = dt.datetime.now(IST)
                    t0 = d.replace(hour=13, minute=0, second=0, microsecond=0).timestamp()
                    make_report(t0, min(now, t0 + 3600), "lunch", "manual")
                    continue
                if req.get("window") == "conference":          # Conference room only, since its AI came on today
                    d = dt.datetime.now(IST)
                    st = json.loads(SCHED_STATE.read_text()) if SCHED_STATE.exists() else {}
                    started = [dt.datetime.fromisoformat(v["started"]).timestamp() for k, v in st.items()
                               if k.startswith(f"{d:%Y-%m-%d}:") and "ch07" in (v.get("cams") or ["ch07"])
                               and v.get("started") and "conference" in k]
                    t0 = min(started) if started else now - PERIOD
                    make_report(t0, now, "conference", "manual", cams=["ch07"])
                    continue
                if req.get("window") == "today":
                    t0 = dt.datetime.now(IST).replace(hour=0, minute=0, second=0).timestamp()
                    make_report(t0, now, "today", "manual")
                else:
                    make_report(now - PERIOD, now, "last hour", "manual")
        except Exception as e:
            log.warning("requests: %s", e)
        time.sleep(8)


# ------------------------------------------------------------------ timed AI sessions (pcedge/ai_schedule.yaml)
SCHED_STATE = DATA / "schedule_state.json"
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def ai_select(cams):
    """Same as the website's AI switches: queue an 'ai_select' command for the gateway (it applies it in seconds)."""
    dev = yaml.safe_load((PC / "nvr.yaml").read_text())["device_id"]
    url = ENV["SUPABASE_URL"].rstrip("/") + "/rest/v1/commands"
    h = {"apikey": ENV["SUPABASE_SERVICE_ROLE_KEY"], "Authorization": "Bearer " + ENV["SUPABASE_SERVICE_ROLE_KEY"],
         "Content-Type": "application/json", "Prefer": "return=minimal"}
    urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(
        {"device_id": dev, "kind": "ai_select", "params": {"cams": list(cams)}}).encode(), method="POST", headers=h), timeout=15)
    log.info("AI cameras -> %s", cams)


def ai_cams_now():
    _, gport = cameras()
    return [c["key"] for c in get(f"http://127.0.0.1:{gport}/api/cams")["cams"] if c["ai"]]


def at(day, hhmm):
    h, m = map(int, hhmm.split(":"))
    return day.replace(hour=h, minute=m, second=0, microsecond=0)


def schedule_loop():
    """Switch to a session's cameras in its window, switch back after it, then write its report.
    State is kept in reports/schedule_state.json, so a restart in the middle of a session carries on correctly."""
    while True:
        try:
            cfg = yaml.safe_load((PC / "ai_schedule.yaml").read_text(encoding="utf-8")) or {}
            state = json.loads(SCHED_STATE.read_text()) if SCHED_STATE.exists() else {}
            now = dt.datetime.now(IST)
            today = f"{now:%Y-%m-%d}"
            for s in cfg.get("sessions") or []:
                key = f"{today}:{s['name']}"
                st = state.get(key, {})
                if DAYS[now.weekday()] not in s.get("days", DAYS) or (s.get("dates") and today not in s["dates"]):
                    continue                   # 'dates': one-off sessions (e.g. ["2026-12-09"])
                t_from, t_to = at(now, s["from"]), at(now, s["to"])
                if t_from <= now < t_to and not st.get("started"):
                    before = ai_cams_now()
                    ai_select(s["cams"])
                    # restore exactly what ran before (if a restart finds the session's own cameras on, keep those)
                    st.update(started=now.isoformat(timespec="seconds"), before=before)
                    log.info("session %s started (before: %s)", s["name"], st["before"])
                elif now >= t_to and st.get("started") and not st.get("ended"):
                    rp = s.get("report")
                    if rp:                     # report first, while the session's cameras are still running
                        try:
                            make_report(at(now, rp["from"]).timestamp(), at(now, rp["to"]).timestamp(),
                                        rp.get("kind", s["name"]), "schedule", cams=rp.get("cams"))
                        except Exception as e:
                            log.warning("session %s report failed: %s", s["name"], e)
                    ai_select(st.get("before") or [])
                    st["ended"] = now.isoformat(timespec="seconds")
                    log.info("session %s ended, AI back on %s", s["name"], st.get("before"))
                state[key] = st
            SCHED_STATE.write_text(json.dumps({k: v for k, v in state.items() if k[:10] >= f"{now - dt.timedelta(days=7):%Y-%m-%d}"}, indent=1))
        except Exception as e:
            log.warning("schedule: %s", e)
        time.sleep(20)


WATCH = DATA / "watch"                   # lunch checks: frames + numbers, local only, deleted after WATCH_KEEP_DAYS
WATCH_EVERY_S, WATCH_KEEP_DAYS = 120, 2


def grab_ai_frame(port):
    """One annotated frame (what the AI sees and draws) from a camera monitor's /video stream."""
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/video", timeout=20) as r:
        buf = b""
        while len(buf) < 3_000_000:
            buf += r.read(16384)
            a = buf.find(b"\xff\xd8")                      # JPEG start / end markers
            b = buf.find(b"\xff\xd9", a + 2) if a >= 0 else -1
            if a >= 0 and b > 0:
                return buf[a:b + 2]
    return None


def watch_loop():
    """During a schedule session with 'watch: true' (lunch): every 2 minutes save each session camera's AI frame and
    what the AI says (people, postures, talking, seated, eating, food seen) to reports/watch/<day>/, so a person (or
    Claude) can check afterwards what the AI got right and wrong. Frames stay on this PC and are deleted after
    WATCH_KEEP_DAYS days; nothing here is uploaded or given to the report AI."""
    while True:
        try:
            now = dt.datetime.now(IST)
            today = f"{now:%Y-%m-%d}"
            for old in WATCH.glob("20*"):                   # clean up old days
                if old.is_dir() and old.name < f"{now - dt.timedelta(days=WATCH_KEEP_DAYS):%Y-%m-%d}":
                    for f in old.iterdir():
                        f.unlink()
                    old.rmdir()
            cfg = yaml.safe_load((PC / "ai_schedule.yaml").read_text(encoding="utf-8")) or {}
            cams, _ = cameras()
            for sess in cfg.get("sessions") or []:
                if not sess.get("watch") or DAYS[now.weekday()] not in sess.get("days", DAYS)                         or (sess.get("dates") and today not in sess["dates"]):
                    continue
                if not (at(now, sess["from"]) <= now < at(now, sess["to"])):
                    continue
                day = WATCH / today
                day.mkdir(parents=True, exist_ok=True)
                for key in sess["cams"]:
                    port = cams.get(key, {}).get("port")
                    if not port:
                        continue
                    try:
                        c = get(f"http://127.0.0.1:{port}/api/cabin")
                        tb = get(f"http://127.0.0.1:{port}/api/tables")
                        jpg = grab_ai_frame(port)
                    except Exception as e:
                        log.debug("watch %s: %s", key, e)
                        continue
                    stamp = f"{now:%H%M%S}_{key}"
                    if jpg:
                        (day / f"{stamp}.jpg").write_bytes(jpg)
                    row = {"t": f"{now:%H:%M:%S}", "cam": key, "fps": c.get("fps"), "in_view": c.get("in_cabin"),
                           "camera_error": c.get("camera_error"),
                           "people": [{"id": p.get("id"), "no": p.get("person_no"), "post": p.get("posture"),
                                       "talking": p.get("talking"), "doing": p.get("doing"), "near": p.get("near")}
                                      for p in c.get("people") or []],
                           "objects": (c.get("objects") or {}).get("current"),
                           "tables": [{"id": t.get("table_id"), "state": t.get("state"),
                                       "seated": sum(1 for x in t.get("seated") or [] if x.get("seated_now")),
                                       "eating": t.get("eating_count"), "food": t.get("food_items"),
                                       "related": t.get("food_related"),
                                       "near": [(q.get("id"), q.get("relation"), q.get("posture"), q.get("at_table"))
                                                for q in t.get("people_near") or []]}
                                      for t in tb.get("tables") or []],
                           "frame": f"{stamp}.jpg" if jpg else None}
                    with open(day / "watch.jsonl", "a", encoding="utf-8") as f:
                        f.write(json.dumps(row, ensure_ascii=False) + "\n")
        except Exception as e:
            log.warning("watch: %s", e)
        time.sleep(WATCH_EVERY_S)


def status_loop():
    while True:
        try:
            t = time.time()
            put_json("status.json", {"at": dt.datetime.now(IST).isoformat(timespec="seconds"), "host": "pc",
                                     "model": MODEL, "rooms_now": sorted({r["room"] for r in take_sample()}),
                                     "next_report": dt.datetime.fromtimestamp(next_report_time(t), IST).strftime("%H:%M")})
        except Exception as e:
            log.warning("status: %s", e)
        time.sleep(60)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--now", action="store_true", help="make one report of the last hour and exit")
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    for k in ("OPENROUTER_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"):
        if not ENV.get(k):
            raise SystemExit(f"{R / '.env'}: {k} missing")
    if a.now:
        now = time.time()
        rep = make_report(now - PERIOD, now, "last hour", "manual")
        print(json.dumps({k: rep.get(k) for k in ("id", "status", "title", "summary", "cost_usd")}, indent=1))
        return
    for f in (sampler, requests_loop, status_loop, dashboard_loop, schedule_loop, watch_loop):
        threading.Thread(target=f, daemon=True, name=f.__name__).start()
    log.info("AI reports running: model %s, sample every %ss, hourly reports %s:00-%s:00", MODEL, SAMPLE_S, *OFFICE)
    while True:
        due = next_report_time(time.time())
        time.sleep(max(1, due + 10 - time.time()))
        try:
            make_report(due - PERIOD, due, "last hour", "schedule")
        except Exception as e:
            log.warning("scheduled report: %s", e)


if __name__ == "__main__":
    main()
