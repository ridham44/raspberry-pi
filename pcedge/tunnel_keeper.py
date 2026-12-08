"""Keeps the website's live-video link working: runs a cloudflared quick tunnel to the gateway (127.0.0.1:8003),
writes its https address to pcedge/tunnel-url.txt (the gateway heartbeat sends it to the website), and starts a
fresh tunnel when the public address stops answering.

Why: a quick tunnel is temporary. After an internet drop Cloudflare can delete it ("Tunnel not found") while
cloudflared keeps retrying the dead one forever, so the website shows no video until someone restarts it.

    cabin\\.venv\\Scripts\\python.exe pcedge\\tunnel_keeper.py        (start.ps1 starts it)
"""
import logging
import re
import socket
import ssl
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

PC = Path(__file__).resolve().parent
CF = PC / "bin" / "cloudflared.exe"
URL_FILE = PC / "tunnel-url.txt"
LOG = PC / "tunnel.log"
CHECK_S = 60            # test the public address this often
FAILS = 3               # this many failed tests in a row = start a new tunnel
log = logging.getLogger("tunnel")


def start():
    """Start cloudflared and wait (up to 2 minutes) for its trycloudflare address."""
    URL_FILE.unlink(missing_ok=True)
    begin = LOG.stat().st_size if LOG.exists() else 0       # only this run's output counts
    f = LOG.open("ab")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    p = subprocess.Popen([str(CF), "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:8003"],
                         stdout=f, stderr=subprocess.STDOUT, creationflags=flags)
    for _ in range(120):
        time.sleep(1)
        if p.poll() is not None:
            break
        with LOG.open("rb") as r:
            r.seek(begin)
            m = re.findall(rb"https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com", r.read())   # not the API in error lines
        if m:
            url = m[-1].decode()
            URL_FILE.write_text(url, encoding="ascii")
            log.info("tunnel up: %s", url)
            return p, url
    log.warning("cloudflared gave no address, retrying")
    stop(p)
    return None, None


def stop(p):
    if p and p.poll() is None:
        p.terminate()
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()


CF_EDGE = ("104.16.230.132", "104.16.231.132")      # Cloudflare edge for *.trycloudflare.com (fallback list)


def works(url):
    """Is the public address answering? Tried through normal DNS, then straight at Cloudflare's edge: the office
    router's DNS can take minutes to learn a new quick-tunnel name, which must not count as a dead tunnel."""
    try:
        with urllib.request.urlopen(url + "/api/cams", timeout=15) as r:
            if r.status == 200:
                return True
    except Exception:
        pass
    host = url.split("//", 1)[1]
    try:
        ips = sorted({a[4][0] for a in socket.getaddrinfo("api.trycloudflare.com", 443, socket.AF_INET)}) or list(CF_EDGE)
    except OSError:
        ips = list(CF_EDGE)
    for ip in ips:
        try:
            with socket.create_connection((ip, 443), timeout=15) as s, \
                    ssl.create_default_context().wrap_socket(s, server_hostname=host) as t:
                t.sendall(f"GET /api/cams HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
                return t.recv(64).split(b" ")[1:2] == [b"200"]
        except Exception:
            continue
    return False


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        handlers=[logging.FileHandler(PC / "tunnel_keeper.log"), logging.StreamHandler()])
    p, url, fails = None, None, 0
    try:
        while True:
            if p is None or p.poll() is not None:
                p, url = start()
                fails = 0
                if p is None:
                    time.sleep(30)
                    continue
                time.sleep(20)               # new quick-tunnel DNS needs a few seconds to resolve
            fails = 0 if works(url) else fails + 1
            if fails:
                log.warning("public address not answering (%d/%d)", fails, FAILS)
            if fails >= FAILS:
                log.warning("starting a new tunnel")
                stop(p)
                p = None
                continue
            time.sleep(CHECK_S)
    finally:
        stop(p)


if __name__ == "__main__":
    main()
