"""Keep the office PC on the Wi-Fi that reaches the cameras' NVR.

On 9 Dec 2026 at 13:21 Windows moved the laptop by itself from 'Raidlayer 3 ACT 500_5G' to 'Raidlayer GTPL 100mbps 5G'
(stronger signal, but a different router): the NVR (192.168.0.200) was unreachable and the lunch AI saw nothing for
40 minutes. This watches the NVR every 20 s; when it has not answered for about a minute and an office network is in
range, it reconnects to the first office network that works (in OFFICE order). If none works it goes back to the
network it was on, so the PC never ends up offline. At home the office networks are not in range: nothing happens.

    cabin\\.venv\\Scripts\\python.exe pcedge\\wifi_keeper.py        (started by pcedge/start.ps1)
"""
import logging
import re
import subprocess
import time
from pathlib import Path

PC = Path(__file__).resolve().parent
OFFICE = ["Raidlayer 3 ACT 500_5G", "Raidlayer 3 ACT 500", "Raidlayer 3 ACT 500_EXT"]   # best first (measured 9 Dec)
CHECK_S, FAILS_BEFORE_FIX, RETRY_S = 20, 3, 180

logging.basicConfig(filename=PC / "wifi_keeper.log", level=logging.INFO,
                    format="%(asctime)s %(levelname)s wifi: %(message)s")
log = logging.getLogger()
NO_WINDOW = 0x08000000                                       # CREATE_NO_WINDOW: no console flashes


def run(*args, timeout=20):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout, creationflags=NO_WINDOW).stdout
    except Exception as e:
        return str(e)


def nvr_host():
    """The NVR address from the camera configs (rtsp://user@HOST:554/...)."""
    for f in sorted((PC / "slots").glob("ch*/cabin.yaml")):
        m = re.search(r"rtsp://[^@\s]*@([\d.]+)", f.read_text(encoding="utf-8", errors="ignore"))
        if m:
            return m.group(1)
    return "192.168.0.200"


def reachable(host):
    return "TTL=" in run("ping", "-n", "1", "-w", "1500", host, timeout=5)


def ssid():
    m = re.search(r"^\s+SSID\s+:\s*(.+)$", run("netsh", "wlan", "show", "interfaces"), re.M)
    return m.group(1).strip() if m else None


def connect(name, host, wait_s=25):
    out = run("netsh", "wlan", "connect", f"name={name}", "interface=Wi-Fi")
    if "successfully" not in out:
        return False                                         # e.g. "not available to connect" (out of range)
    for _ in range(wait_s):
        time.sleep(1)
        if ssid() == name and reachable(host):
            return True
    return False


def main():
    host = nvr_host()
    log.info("watching NVR %s; office networks: %s", host, OFFICE)
    fails, last_fix = 0, 0.0
    while True:
        if reachable(host):
            if fails >= FAILS_BEFORE_FIX:
                log.info("NVR answers again (on %s)", ssid())
            fails = 0
        else:
            fails += 1
            if fails >= FAILS_BEFORE_FIX and time.time() - last_fix >= RETRY_S:
                last_fix, was = time.time(), ssid()
                router = ".".join(host.split(".")[:3]) + ".1"
                if was in OFFICE and reachable(router):
                    log.warning("NVR %s not answering but the office router does (Wi-Fi fine): NVR/camera problem", host)
                    continue
                log.warning("NVR not answering for ~%d s (Wi-Fi: %s): trying the office networks", fails * CHECK_S, was)
                done = next((n for n in OFFICE if connect(n, host)), None)
                if done:
                    log.info("reconnected to %s, NVR answers", done)
                    fails = 0
                elif was and ssid() != was:
                    connect(was, "1.1.1.1")
                    log.warning("no office network reachable, back on %s", ssid())
                else:
                    log.warning("no office network reachable (staying on %s)", was)
        time.sleep(CHECK_S)


if __name__ == "__main__":
    main()
