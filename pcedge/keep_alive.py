"""Keeps the camera / AI stack running on this PC (asked 10 Dec: "camera live and AI processing 24x7").

Run every 5 minutes by Windows Task Scheduler (task "PeopleCounter keep-alive", also at log-on) with pythonw.exe,
so no window flashes. Each run:
  - gateway (cabin/nvr_gateway.py, started by start.ps1) not running -> clears leftovers of the old start.ps1
    (only our own pcedge scripts) and starts start.ps1 again, output to start.log / start.err.log;
  - gateway running but the reporter / tunnel keeper / Wi-Fi keeper missing -> starts just that one;
  - gateway running but its web port 8003 not answering 3 runs in a row (15 min) -> restarts the gateway.
Log: pcedge/keep_alive.log. Install / remove the task: powershell -File pcedge/keep_alive_task.ps1 [-Remove]
"""
import json
import logging
import os
import subprocess
import sys
import time
import urllib.request
from logging.handlers import RotatingFileHandler
from pathlib import Path

import psutil

PC = Path(__file__).resolve().parent
R = PC.parent
PY = R / "cabin" / ".venv" / "Scripts" / "python.exe"
STATE = PC / "keep_alive.state.json"
NO_WINDOW = 0x08000000
# CREATE_NEW_PROCESS_GROUP only. Not DETACHED_PROCESS: PowerShell started without a console exits 0 without running
# its script (tested 11 Dec - this is why "run" started nothing). NO_WINDOW gives a hidden console instead.
DETACHED = 0x00000200
BREAKAWAY = 0x01000000                          # leave Task Scheduler's job so the stack outlives this run

h = RotatingFileHandler(PC / "keep_alive.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
log = logging.getLogger("keep-alive")
log.addHandler(h)
log.setLevel(logging.INFO)

PARTS = {"gateway": "nvr_gateway.py", "reporter": "ai_reports.py", "tunnel": "tunnel_keeper.py",
         "wifi": "wifi_keeper.py"}


def procs():
    """part -> [process] for our own scripts (matched on the script path inside this repo)."""
    out = {k: [] for k in PARTS}
    for p in psutil.process_iter(["name", "cmdline"]):
        try:
            cmd = " ".join(p.info["cmdline"] or []).replace("\\", "/").lower()
        except Exception:
            continue
        if "python" not in (p.info["name"] or "").lower():
            continue
        for k, script in PARTS.items():
            if script in cmd and "raspi2" in cmd:
                out[k].append(p)
    return out


def spawn(args, out=None, err=None):
    kw = dict(cwd=str(PC), stdin=subprocess.DEVNULL, stdout=out or subprocess.DEVNULL, stderr=err or subprocess.DEVNULL)
    try:
        return subprocess.Popen(args, creationflags=NO_WINDOW | DETACHED | BREAKAWAY, **kw)
    except OSError:                                 # job does not allow breakaway
        return subprocess.Popen(args, creationflags=NO_WINDOW | DETACHED, **kw)


def rotate(f, limit=5_000_000):
    if f.exists() and f.stat().st_size > limit:
        f.replace(f.with_suffix(".prev.log"))


def start_all():
    for f in ("start.log", "start.err.log"):
        rotate(PC / f)
    spawn(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden",
           "-File", str(PC / "start.ps1")],
          out=open(PC / "start.log", "a", encoding="utf-8"), err=open(PC / "start.err.log", "a", encoding="utf-8"))


def start_part(k):
    script = str(PC / PARTS[k])
    if k == "reporter":
        rotate(PC / "reports" / "ai_reports.log")
        spawn([str(PY), script], err=open(PC / "reports" / "ai_reports.log", "a", encoding="utf-8"))
    else:
        spawn([str(PY), script])


def port_ok():
    try:
        urllib.request.urlopen("http://127.0.0.1:8003/", timeout=8)
        return True
    except urllib.error.HTTPError:                  # 404 on "/" = the gateway answers
        return True
    except Exception:
        return False


def kill(ps):
    for p in ps:
        try:
            for c in p.children(recursive=True):
                c.kill()
            p.kill()
        except psutil.Error:
            pass


def main():
    st = json.loads(STATE.read_text()) if STATE.exists() else {}
    now = time.time()
    if now - st.get("started", 0) < 240:            # a start is still coming up (models load slowly on this PC)
        return
    ps = procs()
    if not ps["gateway"]:
        left = [p for k in ("reporter", "tunnel", "wifi") for p in ps[k]]
        kill(left)
        for p in psutil.process_iter(["name"]):     # the tunnel keeper's cloudflared
            if (p.info["name"] or "").lower() == "cloudflared.exe":
                kill([p])
        log.warning("gateway not running: starting the stack (cleared %d leftover processes)", len(left))
        start_all()
        st = {"started": now, "port_fail": 0}
    else:
        for k in ("reporter", "tunnel", "wifi"):
            if not ps[k]:
                log.warning("%s not running: starting it", k)
                start_part(k)
        if port_ok():
            st["port_fail"] = 0
        else:
            st["port_fail"] = st.get("port_fail", 0) + 1
            log.warning("gateway port 8003 not answering (%d)", st["port_fail"])
            if st["port_fail"] >= 3:
                log.warning("gateway stuck: restarting it")
                kill(ps["gateway"])                 # start.ps1 then stops the rest; the next run starts everything
                st["port_fail"] = 0
    STATE.write_text(json.dumps(st))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log.exception("keep-alive failed")
        sys.exit(1)
