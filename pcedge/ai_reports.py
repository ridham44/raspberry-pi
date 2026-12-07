"""AI reports on team behaviour, made from the live camera analysis on this PC.

What it does
  1. Every 20 s it reads what each AI camera currently sees (people, posture, activity, talking, objects) from the
     local camera servers. Only these text facts are kept, in pcedge/reports/samples-YYYY-MM-DD.jsonl. No pictures.
  2. Every half hour (:00 and :30), or when someone presses "Generate now" on the website, it turns the last
     30 minutes (or the day so far) into TEAM-LEVEL numbers per room and asks an AI model (OpenRouter) for an
     organisational-behaviour report.
  3. The report is stored in the private Supabase Storage bucket "ai-reports"; the website's AI reports page reads it.

Privacy: only room/team totals and percentages go to the AI. No person numbers, no images, no names, no scores
for individuals. Keys come from the project .env (OPENROUTER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).

    cabin\\.venv\\Scripts\\python.exe pcedge\\ai_reports.py            (start.ps1 starts it)
    cabin\\.venv\\Scripts\\python.exe pcedge\\ai_reports.py --now      (one report of the last 30 min, then exit)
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
        ("conversation", ("talk", "discuss", "meeting")),
        ("eating / drinking", ("eat", "drink")),
        ("reading / writing", ("read", "writ", "book"))]


def category(p):
    text = " ".join([str(p.get("doing") or "")] + [str(x) for x in p.get("near") or []]).lower()
    for name, words in CATS:
        if any(w in text for w in words):
            return name
    if p.get("talking"):
        return "conversation"
    return "no task detected"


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
                            "talk": bool(p.get("talking"))} for p in people],
                     "obj": (d.get("objects") or {}).get("current") or {}})
    return rows


def sample_file(day):
    return DATA / f"samples-{day:%Y-%m-%d}.jsonl"


def load_samples(t0, t1):
    out, d = [], dt.datetime.fromtimestamp(t0, IST).date()
    while d <= dt.datetime.fromtimestamp(t1, IST).date():
        f = sample_file(d)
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


def aggregate(samples, t0, t1):
    rooms = collections.defaultdict(list)
    for s in samples:
        rooms[s["room"]].append(s)
    out = {}
    for room, ss in sorted(rooms.items()):
        ss.sort(key=lambda s: s["t"])
        obs = [p for s in ss for p in s["p"]]
        n = [s["n"] for s in ss]
        post, cat = collections.Counter(p["post"] for p in obs), collections.Counter(p["cat"] for p in obs)
        buckets = collections.defaultdict(list)
        for s in ss:
            buckets[(s["t"] - t0) // 600].append(s)                       # 10-minute steps
        timeline = []
        for b, bs in sorted(buckets.items()):
            bo = [p for s in bs for p in s["p"]]
            bc = collections.Counter(p["cat"] for p in bo)
            top = bc.most_common(1)
            timeline.append({"from": dt.datetime.fromtimestamp(t0 + b * 600, IST).strftime("%H:%M"),
                             "avg_people": round(sum(s["n"] for s in bs) / len(bs), 1),
                             "peak_people": max(s["n"] for s in bs),
                             "standing_pct": pct(sum(p["post"] == "standing" for p in bo), len(bo)),
                             "main_activity": top[0][0] if top else "nobody in view",
                             "activity_pct": {k: pct(v, len(bo)) for k, v in bc.most_common()}})
        objs = collections.defaultdict(float)
        for s in ss:
            for k, v in s["obj"].items():
                objs[k] += v / len(ss)
        out[room] = {
            "minutes_observed": round((ss[-1]["t"] - ss[0]["t"] + SAMPLE_S) / 60, 1),
            "samples": len(ss),
            "avg_fps": round(sum(s.get("fps") or 0 for s in ss) / len(ss), 1),
            "people_avg": round(sum(n) / len(n), 1), "people_peak": max(n), "people_min": min(n),
            "room_occupied_pct": pct(sum(x > 0 for x in n), len(n)),
            "approx_distinct_people": len({p["no"] for p in obs if p["no"]}),
            "posture_pct": {k: pct(v, len(obs)) for k, v in post.most_common()},
            "activity_pct": {k: pct(v, len(obs)) for k, v in cat.most_common()},
            "talking_pct": pct(sum(p["talk"] for p in obs), len(obs)) if any(s.get("talk_ok") for s in ss)
            else "not measured (talking detection is off on this machine)",
            "moments_2plus_standing_pct": pct(sum(sum(p["post"] == "standing" for p in s["p"]) >= 2 for s in ss), len(ss)),
            "objects_avg": {k: round(v, 1) for k, v in sorted(objs.items(), key=lambda x: -x[1]) if v >= 0.3},
            "timeline_10min": timeline,
        }
    return out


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
## Rhythm over time   (use the 10-minute timeline)
## Organisational-behaviour reading
## Suggestions for the team   (2-4 bullets)
## Data quality and limits
Keep the whole report under 450 words."""


def ask_ai(stats, t0, t1, kind, day_stats):
    window = f"{dt.datetime.fromtimestamp(t0, IST):%d %b %Y %H:%M} to {dt.datetime.fromtimestamp(t1, IST):%H:%M} IST"
    user = (f"Report period: {window} ({kind}).\n"
            f"Activity categories come from pose + objects near each person: 'computer work' = at a laptop/keyboard, "
            f"'no task detected' = present but no recognisable activity.\n\n"
            f"Numbers per room for this period:\n{json.dumps(stats, indent=1)}\n\n"
            + (f"For context, the day so far (same format, without timeline):\n{json.dumps(day_stats, indent=1)}\n" if day_stats else ""))
    body = {"model": MODEL, "temperature": 0.3, "max_tokens": 1600, "usage": {"include": True},
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}]}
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


LOCK = threading.Lock()


def make_report(t0, t1, kind, trigger):
    with LOCK:
        samples = load_samples(t0, t1)
        rid = dt.datetime.fromtimestamp(t1, IST).strftime("%Y%m%d-%H%M%S") + ("-m" if trigger == "manual" else "")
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
            if kind != "today" and t0 - day0 > 1800:
                day_stats = {k: {x: y for x, y in v.items() if x != "timeline_10min"}
                             for k, v in aggregate(load_samples(day0, t1), day0, t1).items()}
            try:
                ai = ask_ai(stats, t0, t1, kind, day_stats)
                rep = {**meta, "status": "ok", **ai, "rooms": sorted(stats), "stats": stats}
            except Exception as e:
                log.warning("AI request failed: %s", e)
                rep = {**meta, "status": "failed", "title": "Report could not be generated",
                       "summary": f"The AI service did not answer ({str(e)[:120]}).", "markdown": "",
                       "rooms": sorted(stats), "stats": stats}
        (DATA / f"report-{rid}.json").write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
        put_json(f"reports/{rid}.json", rep)
        idx = get_json("index.json", []) or []
        idx = [x for x in idx if x.get("id") != rid]
        idx.insert(0, {k: rep.get(k) for k in ("id", "created_at", "trigger", "kind", "from", "to", "status", "title",
                                               "summary", "rooms", "model", "cost_usd")})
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
            put_json("today.json", {"date": f"{day:%Y-%m-%d}", "at": day.isoformat(timespec="seconds"), "rooms": stats})
            days = get_json("days.json", {}) or {}
            if stats:
                days[f"{day:%Y-%m-%d}"] = {r: {k: v for k, v in s.items() if k != "timeline_10min"} for r, s in stats.items()}
            put_json("days.json", {k: days[k] for k in sorted(days)[-60:]})
        except Exception as e:
            log.warning("dashboard: %s", e)
        time.sleep(120)


def next_half_hour(t):
    return (int(t) // 1800 + 1) * 1800


def requests_loop():
    while True:
        try:
            for o in list_prefix("requests/"):
                name = "requests/" + o["name"]
                req = get_json(name, {}) or {}
                delete([name])
                now = time.time()
                if req.get("window") == "today":
                    t0 = dt.datetime.now(IST).replace(hour=0, minute=0, second=0).timestamp()
                    make_report(t0, now, "today", "manual")
                else:
                    make_report(now - 1800, now, "last 30 minutes", "manual")
        except Exception as e:
            log.warning("requests: %s", e)
        time.sleep(8)


def status_loop():
    while True:
        try:
            t = time.time()
            put_json("status.json", {"at": dt.datetime.now(IST).isoformat(timespec="seconds"), "host": "pc",
                                     "model": MODEL, "rooms_now": sorted({r["room"] for r in take_sample()}),
                                     "next_report": dt.datetime.fromtimestamp(next_half_hour(t), IST).strftime("%H:%M")})
        except Exception as e:
            log.warning("status: %s", e)
        time.sleep(60)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--now", action="store_true", help="make one report of the last 30 minutes and exit")
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    for k in ("OPENROUTER_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"):
        if not ENV.get(k):
            raise SystemExit(f"{R / '.env'}: {k} missing")
    if a.now:
        now = time.time()
        rep = make_report(now - 1800, now, "last 30 minutes", "manual")
        print(json.dumps({k: rep.get(k) for k in ("id", "status", "title", "summary", "cost_usd")}, indent=1))
        return
    for f in (sampler, requests_loop, status_loop, dashboard_loop):
        threading.Thread(target=f, daemon=True, name=f.__name__).start()
    log.info("AI reports running: model %s, sample every %ss, report every 30 min", MODEL, SAMPLE_S)
    while True:
        due = next_half_hour(time.time())
        time.sleep(max(1, due + 10 - time.time()))
        try:
            make_report(due - 1800, due, "last 30 minutes", "schedule")
        except Exception as e:
            log.warning("scheduled report: %s", e)


if __name__ == "__main__":
    main()
