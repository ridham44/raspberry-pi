#!/usr/bin/env python3
"""Bridge: Cabin Monitor (http://localhost:8001/api/cabin) -> Supabase.

Does not touch cabin_monitor.py. Every few seconds it reads /api/cabin and sends:
  * the live snapshot (people cards, objects now / unique today)      -> live_cabin
  * a person coming into view / leaving, with final attributes        -> visits (source='frame')
  * an object (chair, laptop, tv...) coming into view / leaving       -> object_events
  * a heartbeat with fps and the live-video link     -> devices

Settings: ../camera-app/cloud.yaml (same Supabase project and device key), plus optional
  cabin_url, poll_seconds, person_grace_seconds, object_grace_seconds.
Run:  python3 cabin_sync.py
"""
import json
import os
import logging
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
import yaml

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s cabin-sync: %(message)s")
log = logging.getLogger()

HERE = Path(os.environ.get("CABIN_HOME") or Path(__file__).resolve().parent)   # CABIN_HOME = 2nd camera instance folder
CFG_PATH = Path(os.environ.get("CLOUD_CFG") or HERE.parent / "camera-app" / "cloud.yaml")
CFG = yaml.safe_load(CFG_PATH.read_text())
# Two ways to reach the database. With api_url + pc_token in cloud.yaml (the company's PC token from the Admin
# portal) everything goes through the website's API, which files it under that company: no database key on this PC.
# Without them the old direct Supabase call with the device key is used.
API = (CFG.get("api_url") or "").rstrip("/")
PC_TOKEN = CFG.get("pc_token") or ""
CABIN_URL = CFG.get("cabin_url", "http://localhost:8001/api/cabin")
POLL = float(CFG.get("poll_seconds", 3))
PERSON_GRACE = float(CFG.get("person_grace_seconds", 20))   # = Cabin Monitor reid_seconds: same person if back sooner
OBJECT_GRACE = float(CFG.get("object_grace_seconds", 15))   # object must be missing this long to count as gone
HEARTBEAT = float(CFG.get("heartbeat_seconds", 60))
VIDEO_FILE = CFG.get("video_url_file")
PENDING = HERE / "sync_pending.jsonl"
CABIN_BASE = CABIN_URL.rsplit("/api/", 1)[0]
REID_SAMPLES = int(CFG.get("reid_samples", 4))      # photos collected before deciding who it is
REID_WAIT = float(CFG.get("reid_wait_seconds", 10))  # ...or decide after this long with what we have
REID_MIN_SEEN = float(CFG.get("reid_min_seen_seconds", 8))  # a track gets a Person number only after this long in
REID_MIN_POLLS = int(CFG.get("reid_min_polls", 3))          # view (seen in this many polls): flickers get none

REID = None
_model = HERE / "models" / "reid" / "person_reid_youtu_2021nov.onnx"
if _model.exists():
    from reid import ReID
    REID = ReID(_model, HERE / "reid_data", match=float(CFG.get("reid_match", 0.65)),
                margin=float(CFG.get("reid_margin", 0.05)), log=log)
    log.info("re-identification on (%d people known today)", len(REID.people))
else:
    log.warning("re-identification off: %s missing", _model)


def now_iso(t=None):
    return datetime.fromtimestamp(t or time.time(), timezone.utc).isoformat()


# ---------------------------------------------------------------- sending (ordered, survives offline)
queue = deque()
if PENDING.exists():
    for line in PENDING.read_text().splitlines():
        try:
            queue.append(json.loads(line))
        except ValueError:
            pass


def db_call(name, args):
    """One database function call (ingest, claim_command, finish_command) -> its result."""
    if API and PC_TOKEN:
        body = json.dumps({"device": CFG["device_id"], "name": CFG.get("device_name"), "args": args}).encode()
        req = urllib.request.Request(f"{API}/api/pc/rpc/{name}", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {PC_TOKEN}", "Content-Type": "application/json"})
    else:
        body = json.dumps({"p_device": CFG["device_id"], "p_key": CFG["device_key"], **args}).encode()
        req = urllib.request.Request(CFG["supabase_url"].rstrip("/") + f"/rest/v1/rpc/{name}", data=body, method="POST",
                                     headers={"apikey": CFG["anon_key"], "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        txt = r.read()
    return json.loads(txt) if txt and txt != b"null" else None


def send(msg):
    db_call("ingest", {"p": msg})


def put(msg):
    if msg["type"] in ("cabin", "tables"):          # only the newest snapshot matters
        for m in [m for m in queue if m["type"] == msg["type"]]:
            queue.remove(m)
    queue.append(msg)


def flush():
    while queue:
        msg = queue[0]
        try:
            send(msg)
            queue.popleft()
        except urllib.error.HTTPError as e:
            log.error("rejected %s: %s %s", msg["type"], e.code, e.read()[:200])
            if 400 <= e.code < 500 and e.code != 429:
                queue.popleft()                     # bad message: drop, don't block the rest
            else:
                break
        except Exception as e:
            log.warning("offline (%s), %d waiting", e, len(queue))
            break
    keep = [m for m in queue if m["type"] not in ("cabin", "tables")]
    if keep:
        PENDING.write_text("".join(json.dumps(m) + "\n" for m in keep))
    elif PENDING.exists():
        PENDING.unlink()


# ---------------------------------------------------------------- tracking presence
people_seen = {}      # person_id -> {"first": t, "last": t, "card": {...}}
objects_seen = {}     # (label, key) -> {"first": t, "last": t}


def object_keys(lst):
    """One key per object. ByteTrack id when present; otherwise label + rank (stable enough for counts)."""
    keys, rank = [], {}
    for o in lst:
        if o.get("id") is not None:
            keys.append((o["label"], f"id{o['id']}"))
        else:
            rank[o["label"]] = rank.get(o["label"], 0) + 1
            keys.append((o["label"], f"n{rank[o['label']]}"))
    return keys


def person_card(p):
    """Only what the dashboard shows (keeps each update small)."""
    return {k: p.get(k) for k in ("id", "minutes", "doing", "posture", "attention", "drowsy", "talking",
                                  "gesture", "near", "action", "ppe", "clothing", "clothing_text",
                                  "gender_estimate")}


def fetch_crop(pid):
    try:
        with urllib.request.urlopen(f"{CABIN_BASE}/person/{pid}.jpg", timeout=4) as r:
            return cv2.imdecode(np.frombuffer(r.read(), np.uint8), cv2.IMREAD_COLOR)
    except Exception:
        return None


def assign(pid, st, t, cur):
    """Decide who this track is: someone whose track was just lost, a returning person of today, or a new one."""
    visible = {s["no"] for p2, s in people_seen.items() if p2 in cur and p2 != pid and s["no"] is not None}
    no, score, how = REID.identify(st["feats"], st["first"], visible, float(CFG.get("reid_lost_match", 0.60)))
    st["no"] = no
    log.info("track #%s -> Person %s (%s, score %s)", pid, no, how.upper() if how != "new" else how, score)
    if how == "continued":
        lost = [p2 for p2, s in people_seen.items() if p2 != pid and s["no"] == no and p2 not in cur]
        if lost:                                   # same visit: take over the lost track's visit, no new "in"
            old = people_seen[lost[0]]
            st["vid"], st["first"] = old["vid"], old["first"]
            for p2 in lost:
                del people_seen[p2]
            return
    put({"type": "person_in", "person_id": st["vid"], "person_no": no, "match_score": score,
         "ts": now_iso(st["first"])})


def adopt(pid, st, no, t):
    """Cabin Monitor already knows who this is (its identity step): use its Person number, so the Pi page and
    the website always show the same numbers and identity is not computed twice."""
    REID.people.setdefault(no, {"samples": [], "sessions": [], "inside": False})
    st["no"] = no
    if not REID.people[no]["inside"]:
        REID._start(no, [], st["first"])
    log.info("track #%s -> Person %s (from Cabin Monitor)", pid, no)
    put({"type": "person_in", "person_id": pid, "person_no": no, "match_score": None, "ts": now_iso(st["first"])})


def step(data, t):
    # people
    cur = {p["id"]: p for p in data.get("people", [])}
    for pid, p in cur.items():
        st = people_seen.get(pid)
        if st is None:
            st = people_seen[pid] = {"first": t, "last": t, "card": person_card(p), "no": None,
                                     "feats": [], "fetched": 0.0, "vid": pid}   # vid: track id of the visit row
            log.info("track #%s in view", pid)
            if REID is None:
                put({"type": "person_in", "person_id": pid, "ts": now_iso(t)})
        st.update(last=t, card=person_card(p), polls=st.get("polls", 0) + 1)
        if REID is None:
            continue
        if p.get("person_no") is not None:         # Cabin Monitor identified this person: use its number
            if st["no"] is None:
                adopt(pid, st, p["person_no"], t)
            continue
        if st["no"] is None:                       # identifying: collect a few photos first
            if len(st["feats"]) < REID_SAMPLES and t - st["fetched"] >= 2:
                st["fetched"] = t
                f = REID.features(fetch_crop(pid))
                if f is not None:
                    st["feats"].append(f)
            steady = t - st["first"] >= REID_MIN_SEEN and st["polls"] >= REID_MIN_POLLS
            if st["feats"] and steady and (len(st["feats"]) >= REID_SAMPLES or t - st["first"] >= REID_WAIT):
                assign(pid, st, t, cur)
        elif t - st["fetched"] >= 30:              # keep appearance up to date
            st["fetched"] = t
            REID.add_sample(st["no"], REID.features(fetch_crop(pid)))
    for pid, st in list(people_seen.items()):
        if pid not in people_seen:                  # merged into another track by assign() above
            continue
        if pid not in cur and t - st["last"] > PERSON_GRACE:
            if REID is not None and st["no"] is None:  # gone before it was steady: a flicker, give it no number
                del people_seen[pid]
                continue
            c = st["card"]
            msg = {"type": "person_out", "person_id": st["vid"], "ts": now_iso(st["last"]), "doing": c.get("doing"),
                   "attention": c.get("attention"), "gender": c.get("gender_estimate"),
                   "ppe": c.get("ppe"), "clothing": c.get("clothing")}
            if REID is not None:
                msg["person_no"] = st["no"]
                REID.leave(st["no"], st["last"])
            put(msg)
            log.info("track #%s (Person %s) left after %ds", pid, st["no"], st["last"] - st["first"])
            del people_seen[pid]

    # objects
    objs = data.get("objects", {})
    present = set(object_keys(objs.get("list", [])))
    for k in present:
        if k not in objects_seen:
            objects_seen[k] = {"first": t, "last": t}
            put({"type": "object_in", "label": k[0], "track_key": k[1], "ts": now_iso(t)})
            log.info("%s (%s) in view", *k)
        objects_seen[k]["last"] = t
    for k, st in list(objects_seen.items()):
        if k not in present and t - st["last"] > OBJECT_GRACE:
            put({"type": "object_out", "label": k[0], "track_key": k[1], "ts": now_iso(st["last"])})
            log.info("%s (%s) gone", *k)
            del objects_seen[k]

    # live snapshot (people still within grace stay on the dashboard, no flicker)
    cards = []
    for st in people_seen.values():
        c = st["card"] | {"seen_ago": round(t - st["last"])}
        if REID is not None:
            if st["no"] is None:
                c["identifying"] = True
            else:
                i = REID.info(st["no"], t)
                c |= {"person_no": i["person_no"], "entries": i["entries"], "done_s": i["done_s"],
                      "session_in": now_iso(i["session_in"]) if i["session_in"] else None,
                      "sessions": i["sessions"]}
        cards.append(c)
    mgr = data.get("manager") or {}
    put({"type": "cabin", "in_cabin": data.get("in_cabin", 0), "visitors_today": len(REID.people) if REID else data.get("visitors_today", 0),
         "peak_today": data.get("peak_today", 0), "objects_now": objs.get("current", {}),
         "objects_unique": objs.get("unique_today", {}), "people": cards,
         "system": {"mode": mgr.get("mode"), "heat": mgr.get("heat"),
                    "fps": data.get("fps"), "camera_error": data.get("camera_error")}})


# ---------------------------------------------------------------- smart table
VOLATILE = {"state_duration_s", "last_updated", "current_s", "total_s", "finishes_in_s", "duration_s"}
tables_state = {"last_cmp": None, "last_sent": 0.0, "sent_events": deque(maxlen=500)}


def _stable(x):
    """Copy without fields that change every second (timers are recomputed on the website)."""
    if isinstance(x, dict):
        return {k: _stable(v) for k, v in x.items() if k not in VOLATILE}
    if isinstance(x, list):
        return [_stable(v) for v in x]
    return x


def tables_step(t):
    """Table states + their history from Cabin Monitor's /api/tables -> Supabase."""
    try:
        with urllib.request.urlopen(f"{CABIN_BASE}/api/tables", timeout=5) as r:
            d = json.loads(r.read())
    except Exception:
        return
    if not d.get("enabled"):
        return
    tables = []
    for tb in d.get("tables", []):
        tb = {k: v for k, v in tb.items() if k not in ("interaction_zone",)}
        tb["detections"] = [{"label": x["label"], "conf": x["conf"], "kind": x["kind"]} for x in tb.get("detections", [])]
        for k in ("state_since", "last_updated"):             # Pi local time -> UTC with zone (website shows IST)
            if tb.get(k):
                tb[k] = datetime.fromisoformat(tb[k]).astimezone(timezone.utc).isoformat()
        tables.append(tb)
    cmp = json.dumps(_stable(tables), sort_keys=True, default=str)
    if cmp != tables_state["last_cmp"] or t - tables_state["last_sent"] >= 15:
        tables_state.update(last_cmp=cmp, last_sent=t)
        put({"type": "tables", "tables": tables, "table_crop_ms": d.get("table_crop_ms")})
    for ev in reversed(d.get("history", [])):        # oldest first
        sig = (ev.get("table_id"), ev.get("time"), ev.get("to"), tuple(ev.get("notes") or []))
        if sig in tables_state["sent_events"]:
            continue
        tables_state["sent_events"].append(sig)
        put({"type": "table_event", **{k: ev.get(k) for k in ("table_id", "time", "from", "to", "prev_duration_s",
                                                               "notes", "food_items", "objects", "person_count", "kind")},
             "time": datetime.fromisoformat(ev["time"]).astimezone(timezone.utc).isoformat()})


# ---------------------------------------------------------------- commands from the website
def rpc(name, args):
    return db_call(name, args)


def run_record(cmd):
    """Start a recording in Cabin Monitor and report progress until it is saved."""
    import threading

    def work():
        cid, params = cmd["id"], cmd.get("params") or {}
        try:
            req = urllib.request.Request(f"{CABIN_BASE}/api/record", method="POST", headers={"Content-Type": "application/json"},
                                         data=json.dumps({"seconds": params.get("seconds", 120), "fps": params.get("fps", 8)}).encode())
            with urllib.request.urlopen(req, timeout=10) as r:
                st = json.loads(r.read())
            log.info("recording started: %s", st.get("file"))
            while True:
                time.sleep(3)
                with urllib.request.urlopen(f"{CABIN_BASE}/api/record", timeout=5) as r:
                    st = json.loads(r.read())
                if not st.get("active"):
                    break
                rpc("finish_command", {"p_id": cid, "p_status": "running",
                                       "p_result": {"file": st.get("file"), "analysed": st.get("analysed"),
                                                    "left_s": st.get("left_s"), "frames": st.get("frames"),
                                                    "started": st.get("started"), "seconds": st.get("seconds")}})
            ok = not st.get("error") and st.get("frames", 0) > 0
            rpc("finish_command", {"p_id": cid, "p_status": "done" if ok else "failed",
                                   "p_result": {k: st.get(k) for k in ("file", "analysed", "frames", "seconds", "size_mb",
                                                                    "analysed_mb", "error", "started")}})
            log.info("recording finished: %s (%s frames, %s MB)", st.get("file"), st.get("frames"), st.get("size_mb"))
        except Exception as e:
            log.warning("recording command failed: %s", e)
            try:
                rpc("finish_command", {"p_id": cid, "p_status": "failed", "p_result": {"error": str(e)[:300]}})
            except Exception:
                pass
    threading.Thread(target=work, daemon=True, name="record").start()


def check_commands():
    try:
        cmd = rpc("claim_command", {})
    except Exception:
        return
    if cmd and cmd.get("kind") == "record":
        run_record(cmd)


def heartbeat(data):
    hb = {"type": "heartbeat", "fps": (data or {}).get("fps"), "cpu_temp": None, "source": "cabin-monitor",
          "error": (data or {}).get("camera_error") if data else "cabin monitor not answering"}
    if VIDEO_FILE:
        try:
            u = Path(VIDEO_FILE).read_text().strip()
            if u:
                hb["video_url"] = u
        except FileNotFoundError:
            pass
    put(hb)


def main():
    log.info("reading %s every %ss -> %s", CABIN_URL, POLL, API or CFG.get("supabase_url"))
    put({"type": "reset", "source": "frame"})       # close visits/objects left open by a previous run
    if REID is not None:
        REID.close_all(time.time())
    last_hb, last_snapshot, last_sent, was_ok, last_cmd = 0.0, None, 0.0, False, 0.0
    while True:
        t = time.time()
        if t - last_cmd >= 3:
            last_cmd = t
            check_commands()
        data = None
        try:
            with urllib.request.urlopen(CABIN_URL, timeout=5) as r:
                data = json.loads(r.read())
        except Exception as e:
            log.warning("cabin monitor not answering: %s", e)
        if (data is not None) != was_ok:            # monitor came up / went down: report at once
            was_ok, last_hb = data is not None, 0.0
        if data is not None:
            step(data, t)
            snap = queue[-1] if queue and queue[-1]["type"] == "cabin" else None
            if snap is not None:                    # skip unchanged snapshots (saves Realtime messages)
                cmp = json.dumps({k: v for k, v in snap.items() if k != "system"}, sort_keys=True, default=str)
                if cmp == last_snapshot and t - last_sent < 15:   # unchanged: still refresh every 15 s
                    queue.pop()
                else:
                    last_snapshot, last_sent = cmp, t
            tables_step(t)
        if t - last_hb >= HEARTBEAT:
            last_hb = t
            heartbeat(data)
        flush()
        time.sleep(max(0.5, POLL - (time.time() - t)))


if __name__ == "__main__":
    main()
