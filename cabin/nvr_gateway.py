#!/usr/bin/env python3
"""NetraIQ NVR gateway (port 8003): every office CCTV camera for the website, and which cameras get AI.

  * Snapshots: one still per camera every few seconds (NVR HTTPS snapshot.cgi, digest auth). No video decoding,
    so viewing all cameras costs almost nothing.          GET /snap/<key>.jpg
  * Camera list + who is AI-processed:                    GET /api/cams
  * AI view of a processed camera (proxied from its local Cabin Monitor instance): GET /ai/<key>/video | /ai/<key>/raw
  * AI selection: the website queues an 'ai_select' command (Supabase commands table, device = this gateway);
    this service claims it and starts/stops the per-camera Cabin Monitor services (max `max_ai`, memory permitting).
  * Heartbeat with this gateway's tunnel URL -> devices.video_url, so the website can reach it.

Settings: ../camera-app/nvr.yaml (chmod 600: NVR login, device keys).
"""
import atexit
import json
import logging
import os
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np
import yaml

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s nvr-gateway: %(message)s")
log = logging.getLogger()

HERE = Path(__file__).resolve().parent
CFG = yaml.safe_load(Path(os.environ.get("NVR_CFG") or HERE.parent / "camera-app" / "nvr.yaml").read_text())
CAMS = CFG["cameras"]                      # list of {key, name, device, snapshot, port, units:[...]}
BY_KEY = {c["key"]: c for c in CAMS}
MAX_AI = int(CFG.get("max_ai", 4))
SEL_FILE = Path(CFG.get("selection_file") or HERE / "ai_selection.json")
SNAP_W = int(CFG.get("snapshot_width", 640))
SNAP_EVERY = float(CFG.get("snapshot_every_s", 5))

_ctx = ssl.create_default_context(); _ctx.check_hostname = False; _ctx.verify_mode = ssl.CERT_NONE   # NVR self-signed cert


def opener_for(user, pw, url):
    pm = urllib.request.HTTPPasswordMgrWithDefaultRealm()
    pm.add_password(None, url.split("/cgi-bin")[0], user, pw)
    return urllib.request.build_opener(urllib.request.HTTPSHandler(context=_ctx),
                                       urllib.request.HTTPDigestAuthHandler(pm), urllib.request.HTTPBasicAuthHandler(pm))


SNAPS = {c["key"]: {"jpg": None, "t": 0.0, "err": None} for c in CAMS}
OPENERS = {}


def grab(cam):
    s = cam.get("snapshot")
    if not s:
        return
    if cam["key"] not in OPENERS:
        OPENERS[cam["key"]] = opener_for(s["user"], s["password"], s["url"])
    try:
        with OPENERS[cam["key"]].open(s["url"], timeout=8) as r:
            data = r.read()
        im = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if im is None:
            raise RuntimeError("not an image")
        if im.shape[1] > SNAP_W:
            im = cv2.resize(im, (SNAP_W, int(im.shape[0] * SNAP_W / im.shape[1])), interpolation=cv2.INTER_AREA)
        ok, jpg = cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, 72])
        SNAPS[cam["key"]].update(jpg=jpg.tobytes(), t=time.time(), err=None)
    except Exception as e:                                       # keep the last good picture, report the error
        SNAPS[cam["key"]]["err"] = str(e)[:120]


def snapshot_loop(worker, n_workers):
    mine = [c for i, c in enumerate(CAMS) if i % n_workers == worker and c.get("snapshot")]
    while True:
        t0 = time.time()
        for c in mine:
            grab(c)
        time.sleep(max(0.5, SNAP_EVERY - (time.time() - t0)))


# ------------------------------------------------------------------ AI selection (start/stop Cabin Monitor services)
# Raspberry Pi: each camera's Cabin Monitor + sync are systemd units. Windows / no systemd ("process" mode):
# the gateway runs them itself as child processes, named like the units (cabin-slot@ch08, cabin-slot-sync@ch08),
# from the slot folder <slots_dir>/<key> (cabin.yaml, cloud.yaml, camera.secret).
MODE = CFG.get("units_mode") or ("systemd" if shutil.which("systemctl") else "process")
SLOTS_DIR = Path(CFG.get("slots_dir") or HERE.parent / "slots")
PY = CFG.get("python") or sys.executable
PROCS = {}                                   # unit name -> Popen (process mode)


def _unit_cmd(u):
    kind, _, key = u.partition("@")
    slot = SLOTS_DIR / key
    env = {**os.environ, "PYTHONUNBUFFERED": "1", "CABIN_HOME": str(slot), "CLOUD_CFG": str(slot / "cloud.yaml")}
    script = {"cabin-slot": "cabin_monitor.py", "cabin-slot-sync": "cabin_sync.py"}.get(kind)
    if script is None or not slot.is_dir():
        return None
    return [PY, str(HERE / script)], env, slot, slot / ("run.log" if kind == "cabin-slot" else "sync.log")


def unit_active(u):
    if MODE == "systemd":
        return subprocess.run(["systemctl", "is-active", "--quiet", u]).returncode == 0
    p = PROCS.get(u)
    return p is not None and p.poll() is None


def unit_start(u):
    if MODE == "systemd":
        subprocess.run(["sudo", "-n", "systemctl", "start", u], check=False); return
    if unit_active(u):
        return
    spec = _unit_cmd(u)
    if spec is None:
        log.warning("cannot start %s: no slot folder %s", u, SLOTS_DIR / u.partition("@")[2]); return
    cmd, env, cwd, logf = spec
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    PROCS[u] = subprocess.Popen(cmd, env=env, cwd=cwd, stdout=open(logf, "ab"), stderr=subprocess.STDOUT,
                                creationflags=flags)
    log.info("started %s (pid %d)", u, PROCS[u].pid)


def unit_stop(u):
    if MODE == "systemd":
        subprocess.run(["sudo", "-n", "systemctl", "stop", u], check=False); return
    p = PROCS.pop(u, None)
    if p is not None and p.poll() is None:
        p.terminate()
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()
        log.info("stopped %s", u)


def _restart_crashed():                     # process mode: like systemd Restart=on-failure
    while True:
        time.sleep(10)
        for u, p in list(PROCS.items()):
            if p.poll() not in (None, 0):
                log.warning("%s exited with code %s, restarting", u, p.returncode)
                PROCS.pop(u, None)
                unit_start(u)


@atexit.register
def _stop_all():
    for u in list(PROCS):
        unit_stop(u)


def ai_state():
    return {c["key"]: all(unit_active(u) for u in c["units"][:1]) for c in CAMS if c.get("units")}


def mem_available_mb():
    try:
        import psutil
        return int(psutil.virtual_memory().available // 2**20)
    except ImportError:
        for ln in open("/proc/meminfo"):
            if ln.startswith("MemAvailable:"):
                return int(ln.split()[1]) // 1024
    return 0


APPLY_LOCK = threading.Lock()


def apply_selection(keys):
    keys = [k for k in dict.fromkeys(keys) if k in BY_KEY and BY_KEY[k].get("units")][:MAX_AI]
    with APPLY_LOCK:
        for c in CAMS:                                           # stop first, frees memory for the new ones
            if c.get("units") and c["key"] not in keys:
                for u in reversed(c["units"]):
                    unit_stop(u)
        started, skipped = [], []
        for k in keys:
            c = BY_KEY[k]
            if unit_active(c["units"][0]):
                started.append(k); continue
            if mem_available_mb() < int(CFG.get("min_free_mb", 700)):
                skipped.append(k); log.warning("not starting AI on %s: low memory", k); continue
            for u in c["units"]:
                unit_start(u)
            started.append(k)
            time.sleep(8)                                        # let it load its models before the next one
        SEL_FILE.write_text(json.dumps({"cams": started, "at": time.time()}))
        log.info("AI selection applied: %s (skipped: %s)", started, skipped)
        return {"cams": started, "skipped": skipped}


def rpc(name, args):
    body = json.dumps({"p_device": CFG["device_id"], "p_key": CFG["device_key"], **args}).encode()
    req = urllib.request.Request(CFG["supabase_url"].rstrip("/") + f"/rest/v1/rpc/{name}", data=body, method="POST",
                                 headers={"apikey": CFG["anon_key"], "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        txt = r.read()
    return json.loads(txt) if txt and txt != b"null" else None


def command_loop():
    last_hb = 0.0
    while True:
        try:
            cmd = rpc("claim_command", {})
            if cmd and cmd.get("kind") == "ai_select":
                cams = (cmd.get("params") or {}).get("cams") or []
                log.info("command %s: AI on %s", cmd["id"], cams)
                res = apply_selection(cams)
                rpc("finish_command", {"p_id": cmd["id"], "p_status": "done", "p_result": res})
            elif cmd:
                rpc("finish_command", {"p_id": cmd["id"], "p_status": "failed", "p_result": {"error": "unknown command"}})
            if time.time() - last_hb > 20:
                # source tells the website which machine runs the AI: "nvr-gateway" = Pi, "nvr-gateway-pc" = PC
                host = CFG.get("host_kind") or ("pc" if MODE == "process" else "pi")
                hb = {"type": "heartbeat", "source": "nvr-gateway" + ("-pc" if host == "pc" else ""), "fps": None,
                      "cpu_temp": cpu_temp(), "error": None}
                try:
                    u = Path(CFG.get("video_url_file") or Path(tempfile.gettempdir()) / "tunnel-url-nvr").read_text().strip()
                    if u:
                        hb["video_url"] = u
                except FileNotFoundError:
                    pass
                rpc("ingest", {"p": hb}); last_hb = time.time()
        except Exception as e:
            log.warning("cloud: %s", str(e)[:200])
        time.sleep(4)


def cpu_temp():
    try:
        return round(int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000, 1)
    except Exception:
        return None


# ------------------------------------------------------------------ web server
class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _head(self, code, ctype, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        p = self.path.split("?")[0].rstrip("/")
        if p == "/api/cams":
            st = ai_state()
            out = [{"key": c["key"], "name": c["name"], "device": c["device"], "ai": st.get(c["key"], False),
                    "can_ai": bool(c.get("units")), "snap_age": round(time.time() - SNAPS[c["key"]]["t"], 1) if SNAPS[c["key"]]["t"] else None,
                    "snap_err": SNAPS[c["key"]]["err"], "has_snap": bool(c.get("snapshot"))} for c in CAMS]
            body = json.dumps({"cams": out, "max_ai": MAX_AI, "mem_free_mb": mem_available_mb(), "temp": cpu_temp()}).encode()
            self._head(200, "application/json"); self.wfile.write(body); return
        if p.startswith("/snap/") and p.endswith(".jpg"):
            s = SNAPS.get(p[6:-4])
            if not s or not s["jpg"]:
                self._head(404, "text/plain"); self.wfile.write(b"no picture yet"); return
            self._head(200, "image/jpeg"); self.wfile.write(s["jpg"]); return
        if p.startswith("/ai/"):
            parts = p.split("/")                                  # ['', 'ai', key, 'video'|'raw'] or [..., 'person', '<id>.jpg']
            c = BY_KEY.get(parts[2]) if len(parts) in (4, 5) else None
            if len(parts) == 5:                                   # live cropped photo of one person (dashboard cards)
                ok = parts[3] == "person" and parts[4].endswith(".jpg") and parts[4][:-4].isdigit()
                sub = f"person/{parts[4]}"
            else:
                ok, sub = parts[3] in ("video", "raw"), parts[3]
            if not c or not c.get("port") or not ok:
                self._head(404, "text/plain"); return
            try:
                up = urllib.request.urlopen(f"http://127.0.0.1:{c['port']}/{sub}", timeout=10)
            except Exception:
                self._head(503, "text/plain"); self.wfile.write(b"AI not running on this camera"); return
            self._head(200, up.headers.get("Content-Type", "multipart/x-mixed-replace"))
            try:
                while True:
                    chunk = up.read(16384)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                up.close()
            return
        self._head(404, "text/plain")


def main():
    if SEL_FILE.exists():                                        # restore the last AI choice after a reboot
        try:
            threading.Thread(target=apply_selection, args=(json.loads(SEL_FILE.read_text())["cams"],), daemon=True).start()
        except Exception as e:
            log.warning("could not restore selection: %s", e)
    n = int(CFG.get("snapshot_workers", 3))
    for i in range(n):
        threading.Thread(target=snapshot_loop, args=(i, n), daemon=True).start()
    threading.Thread(target=command_loop, daemon=True).start()
    if MODE == "process":
        threading.Thread(target=_restart_crashed, daemon=True).start()
    port = int(CFG.get("port", 8003))
    host = CFG.get("host", "0.0.0.0")                        # PC: 127.0.0.1 (only the tunnel connects)
    log.info("NVR gateway on %s:%d, %d cameras, AI max %d, units: %s", host, port, len(CAMS), MAX_AI, MODE)
    try:
        ThreadingHTTPServer((host, port), H).serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
