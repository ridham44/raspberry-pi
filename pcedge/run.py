"""Start / stop / check the camera + AI stack by hand (user, 10 Dec: "nothing starts until I say").

    run            start everything in the background (gateway + AI cameras, reporter, tunnel, Wi-Fi keeper)
    run stop       stop everything
    run status     what is running, which cameras send pictures, which have AI

(run.cmd in the repo root calls this with the right Python.) Starting twice is refused, so nothing runs double.
"""
import json
import sys
import time
import urllib.request

import psutil

import keep_alive as K


def running():
    ps = K.procs()
    return {k: v for k, v in ps.items() if v}


def status():
    ps = running()
    if not ps:
        print("Stopped. Start with:  run")
        return
    print("Running parts:", ", ".join(sorted(ps)), "" if "gateway" in ps else "  (gateway missing: run stop, then run)")
    try:
        d = json.load(urllib.request.urlopen("http://127.0.0.1:8003/api/cams", timeout=20))
        live = [c for c in d["cams"] if c["snap_age"] is not None and c["snap_age"] < 30]
        print(f"Cameras sending pictures: {len(live)} of {len(d['cams'])}")
        print("AI on:", ", ".join(f"{c['key']} {c['name']}" for c in d["cams"] if c["ai"]) or "none yet (starts within ~2 min)")
        print(f"Free memory: {d['mem_free_mb']} MB")
    except Exception as e:
        print("Gateway not answering yet (it takes 1-2 min to start):", e)
    try:
        print("Website live address:", (K.PC / "tunnel-url.txt").read_text().strip())
    except OSError:
        pass


def start():
    if running():
        print("Already running - not starting a second copy.\n")
        return status()
    K.start_all()
    print("Starting (cameras need 1-2 min, AI 2-4 min on this PC)...")
    for _ in range(36):                                   # wait up to 3 min for the gateway
        time.sleep(5)
        if K.port_ok():
            break
    status()


def stop():
    ps = running()
    if not ps:
        print("Already stopped.")
        return
    K.kill(ps.get("gateway", []))                          # with its AI camera processes
    K.kill([p for k in ("reporter", "tunnel", "wifi") for p in ps.get(k, [])])
    for p in psutil.process_iter(["name"]):
        if (p.info["name"] or "").lower() == "cloudflared.exe":
            K.kill([p])
    print("Stopped:", ", ".join(sorted(ps)))


if __name__ == "__main__":
    cmd = (sys.argv[1:] or ["start"])[0].lower()
    {"start": start, "stop": stop, "status": status}.get(cmd, lambda: print(__doc__))()
