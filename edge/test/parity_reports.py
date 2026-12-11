"""Python half of the AI reports parity test (edge/test/parity_reports.ts runs it).

Imports pcedge/ai_reports.py as a module (its main() is behind `if __name__ == "__main__"`, so no loops start) and
runs the plan in <tmp>/plan.json through the ORIGINAL functions, with everything outside faked:
  * DATA -> <tmp>/py_data (copies of the sample / env files): report files are written there, never in pcedge/reports
  * Supabase Storage -> an in-memory store; OpenRouter -> canned answers (urllib.request.urlopen is replaced and
    refuses every other URL), clock -> plan["fixed_now"]
Writes <tmp>/py_out.json.

    cabin\\.venv\\Scripts\\python.exe edge\\test\\parity_reports.py <tmp>
"""
import base64
import datetime as dt
import io
import json
import logging
import sys
import time as _time
import types
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pcedge"))
import ai_reports as A  # noqa: E402

tmp = Path(sys.argv[1])
plan = json.loads((tmp / "plan.json").read_text(encoding="utf-8"))
CLOCK = {"t": plan["fixed_now"]}


class StopLoop(Exception):
    """time.sleep() of a loop: every loop sleeps outside its try, so this ends it after exactly one round."""


def stop_sleep(s):
    raise StopLoop()

# ---- redirect files, clock, storage, HTTP
A.DATA = tmp / "py_data"
A.SCHED_STATE = A.DATA / "schedule_state.json"
A.WATCH = A.DATA / "watch"


class FakeDT(dt.datetime):
    @classmethod
    def now(cls, tz=None):
        return cls.fromtimestamp(CLOCK["t"], tz)


A.dt = types.SimpleNamespace(datetime=FakeDT, timedelta=dt.timedelta, time=dt.time, timezone=dt.timezone, date=dt.date)
A.time = types.SimpleNamespace(time=lambda: CLOCK["t"], sleep=stop_sleep)

LOGS, REQS, PUTS, MODE, CALLS = [], [], [], {"fail": False}, []
HTTP = plan["http"]
SB = A.ENV.get("SUPABASE_URL", "").rstrip("/")
STORE = json.loads(json.dumps(plan["seed"]))


class ListHandler(logging.Handler):
    def emit(self, r):
        LOGS.append([r.levelname, r.getMessage()])


A.log.handlers[:] = [ListHandler()]
A.log.setLevel(logging.INFO)
A.log.propagate = False


def get_json(name, default=None):
    return json.loads(json.dumps(STORE[name])) if name in STORE else default


def put_json(name, obj):
    v = json.loads(json.dumps(obj, ensure_ascii=False))
    STORE[name] = v
    PUTS.append([name, json.loads(json.dumps(v))])


def list_prefix(prefix):
    return [{"name": k[len(prefix):]} for k in sorted(STORE) if k.startswith(prefix)]


def delete(names):
    for n in names:
        STORE.pop(n, None)
    PUTS.append(["DELETE", names])


A.get_json, A.put_json, A.list_prefix, A.delete = get_json, put_json, list_prefix, delete


def fake_answer(body):
    system, user = body["messages"][0]["content"], body["messages"][1]["content"]
    if system == A.GU_SYSTEM:
        content = "Sure:\n```json\n" + user + "\n```"
    elif system.startswith("You answer questions"):
        content = "  Answer: **3 people** on average.\n- one\n"
    else:
        content = ("TITLE:  Parity check report  \nSUMMARY: Everything matched the camera numbers.\r\n\n## Key takeaways\n"
                   "- Calm hour.\n- SUMMARY: not a header here\nTITLE: second title line\n\n## Data quality and limits\n"
                   "Camera estimates.\n\n")
    return {"model": "test/model-1", "choices": [{"message": {"content": content}}],
            "usage": {"prompt_tokens": 1000, "completion_tokens": 200, "cost": 0.0123}}


class Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_urlopen(req, timeout=None, **kw):
    url = req.full_url if hasattr(req, "full_url") else str(req)
    if not url.startswith("https://openrouter.ai/"):         # fake local servers / Supabase REST; nothing real
        method = req.get_method() if hasattr(req, "get_method") else "GET"
        data = getattr(req, "data", None)
        shown = url.replace(SB, "<supabase>") if SB else url
        CALLS.append([method, shown, json.loads(data) if data else None])
        h = HTTP.get(shown)
        if h is None:
            raise urllib.error.URLError("blocked by parity test")
        if "status" in h:
            raise urllib.error.HTTPError(url, h["status"], "Internal Server Error", {}, None)
        return Resp(h["body"].encode() if "body" in h else base64.b64decode(h["b64"]))
    body = json.loads(req.data.decode("utf-8"))
    REQS.append(body)
    if MODE["fail"]:
        raise urllib.error.HTTPError(url, 500, "Internal Server Error", {}, None)
    return Resp(json.dumps(fake_answer(body)).encode())


urllib.request.urlopen = fake_urlopen


def step():
    LOGS.clear(), REQS.clear(), PUTS.clear(), CALLS.clear()


def captured():
    return {"requests": [json.loads(json.dumps(x)) for x in REQS], "puts": PUTS[:], "logs": LOGS[:], "calls": CALLS[:]}


def env_conv(e):
    return {room: {**{k: v for k, v in x.items() if k != "_steps"},
                   "_steps": {str(int(b)): list(v) for b, v in x["_steps"].items()}} for room, x in e.items()}


# ---- run the plan
out = {
    "constants": {k: getattr(A, k) for k in ("SYSTEM", "LUNCH_SYSTEM", "CONFERENCE_SYSTEM", "ASK_SYSTEM", "RULE_TEAM",
                                             "RULE_PERSON", "GU_SYSTEM", "MODEL", "SAMPLE_S", "PERIOD")},
    "cats": [[n, list(w)] for n, w in A.CATS],
    "room_names": {k: list(v) for k, v in A.room_names().items()},
    "office_map": A.office_map(),
    "next_report_time": [A.next_report_time(t) for t in plan["next_times"]],
    "round": [round(x) if n is None else round(x, n) for x, n in plan["round_cases"]],
    "repr": [repr(float(x)) for x in plan["repr_cases"]],
    "edge_persons": [[A.category(p), A.kitchen_task(p)] for p in plan["person_rows"]],
}
for w in plan["windows"]:
    t0, t1, cams = w["t0"], w["t1"], w.get("cams")
    ss = A.load_samples(t0, t1)
    if cams:
        ss = [x for x in ss if x["cam"] in cams]
    srt = sorted(ss, key=lambda s: s["t"])
    raw = [{"doing": p["cat"], "near": list(s["obj"])[:2], "posture": p["post"], "talking": p["talk"]}
           for s in ss for p in s["p"]]
    r = {"n_samples": len(ss), "samples": ss, "aggregate": A.aggregate(ss, t0, t1), "table_stats": A.table_stats(srt),
         "table_detail": list(A.table_detail(ss, t0, t1)), "lunch_moments": A.lunch_moments(srt),
         "env_stats": env_conv(A.env_stats(t0, t1)), "person_table": A.person_table(ss),
         "category": [A.category(p) for p in raw], "kitchen_task": [A.kitchen_task(p) for p in raw]}
    if w.get("report"):
        step()
        MODE["fail"] = bool(w.get("ai_fail"))
        try:
            rep, raised = A.make_report(t0, t1, w["kind"], w["trigger"], cams=cams), False
        except Exception:
            rep, raised = None, True
        f = A.DATA / f"report-{rep['id']}.json" if rep else None
        r["make_report"] = {"ret": rep, "raised": raised, "file": f.read_bytes().decode("utf-8") if f and f.exists() else None,
                            **captured()}
        MODE["fail"] = False
    out["w:" + w["name"]] = r
for i, q in enumerate(plan["questions"]):
    step()
    A.PER_PERSON = q["per_person"]
    A.answer_question(q["req"])
    out[f"question{i}"] = captured()
for rid in plan["translate"]:
    step()
    A.translate_report(rid)
    out["translate:" + rid] = captured()
LOOPS = {"sampler": A.sampler, "status": A.status_loop, "dashboard": A.dashboard_loop, "schedule": A.schedule_loop,
         "watch": A.watch_loop, "requests": A.requests_loop}
for i, s in enumerate(plan["loop_steps"]):                    # one round of each loop (sleep raises StopLoop)
    step()
    CLOCK["t"] = s["now"]
    try:
        LOOPS[s["loop"]]()
    except StopLoop:
        pass
    out[f"loop{i}:{s['loop']}"] = captured()
CLOCK["t"] = plan["fixed_now"]
out["store"] = STORE

(tmp / "py_out.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
print("python side done:", len(out), "results")
