"""Sends counts, crossings and heartbeats to Supabase (ingest() function) in a background thread.

Settings come from cloud.yaml (not committed: it holds the device key):
  supabase_url: https://xxxx.supabase.co
  anon_key: eyJ...            # public anon key
  device_id: work24rspi
  device_key: <from schema.sql output>
  heartbeat_seconds: 60
  video_url_file: /tmp/tunnel-url   # optional, written by start-tunnel.sh

If the internet is down, messages wait in a queue that is also saved to disk
(pending.jsonl), so no crossing is lost; they are sent when the connection returns.
"""
import json
import logging
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import yaml

log = logging.getLogger("cloud-sync")


class CloudSync:
    def __init__(self, cfg_path, status_fn, summary_fn):
        cfg = yaml.safe_load(Path(cfg_path).read_text())
        self.url = cfg["supabase_url"].rstrip("/") + "/rest/v1/rpc/ingest"
        self.anon = cfg["anon_key"]
        self.device = cfg["device_id"]
        self.key = cfg["device_key"]
        self.hb_every = float(cfg.get("heartbeat_seconds", 60))
        self.video_file = cfg.get("video_url_file")
        self.status_fn = status_fn        # () -> dict (fps, cpu_temp, source, error, objects)
        self.summary_fn = summary_fn      # () -> counter summary dict or None
        self.pending_file = Path(cfg_path).with_name("pending.jsonl")
        self.q = deque()
        self.cv = threading.Condition()
        self._load_pending()
        self.last_live = None
        threading.Thread(target=self._sender, daemon=True, name="cloud-send").start()
        threading.Thread(target=self._ticker, daemon=True, name="cloud-tick").start()
        log.info("cloud sync on -> %s as %s (%d pending)", cfg["supabase_url"], self.device, len(self.q))

    # ---------------------------------------------------------------- public hooks
    def crossing(self, ev):
        self._put({"type": "crossing", "ts": datetime.now(timezone.utc).isoformat(),
                   "door": ev["door"], "direction": ev["dir"], "track_id": ev.get("id")})
        self.push_live(force=True)

    def reset(self):
        self._put({"type": "reset"})
        self.push_live(force=True)

    def push_live(self, force=False):
        s = self.summary_fn()
        if s is None:
            return
        st = self.status_fn()
        live = {"type": "live", "inside": s["inside"], "total_in": s["total_in"],
                "total_out": s["total_out"], "tracking": s.get("tracking", 0),
                "doors": [{"name": d["name"], "in": d["in"], "out": d["out"]} for d in s["doors"]],
                "objects": st.get("objects", {})}
        if force or live != self.last_live:
            self.last_live = live
            # only the newest live state matters: drop older unsent ones
            with self.cv:
                self.q = deque(m for m in self.q if m.get("type") != "live")
            self._put(live)

    # ---------------------------------------------------------------- internals
    def _put(self, msg):
        with self.cv:
            self.q.append(msg)
            self.cv.notify()

    def _ticker(self):
        last_hb = 0
        while True:
            try:
                self.push_live()              # sent only if something changed
                if time.time() - last_hb >= self.hb_every:
                    last_hb = time.time()
                    st = self.status_fn()
                    hb = {"type": "heartbeat", "fps": st.get("fps"), "cpu_temp": st.get("cpu_temp"),
                          "source": st.get("source"), "error": st.get("error")}
                    if self.video_file:
                        try:
                            u = Path(self.video_file).read_text().strip()
                            if u:
                                hb["video_url"] = u
                        except FileNotFoundError:
                            pass
                    self._put(hb)
            except Exception:
                log.exception("cloud tick failed")
            time.sleep(5)

    def _send(self, msg):
        body = json.dumps({"p_device": self.device, "p_key": self.key, "p": msg}).encode()
        req = urllib.request.Request(self.url, data=body, method="POST", headers={
            "apikey": self.anon,
            "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            r.read()

    def _sender(self):
        backoff = 2
        while True:
            with self.cv:
                while not self.q:
                    self.cv.wait()
                msg = self.q[0]
            try:
                self._send(msg)
                with self.cv:
                    if self.q and self.q[0] is msg:
                        self.q.popleft()
                backoff = 2
                if self.pending_file.exists() and msg.get("type") == "crossing":
                    self._save_pending()
            except urllib.error.HTTPError as e:
                detail = e.read()[:300]
                log.error("supabase rejected %s: %s %s", msg.get("type"), e.code, detail)
                if 400 <= e.code < 500 and e.code != 429:
                    with self.cv:                     # bad message: drop it, don't block the queue
                        if self.q and self.q[0] is msg:
                            self.q.popleft()
                else:
                    self._wait(backoff); backoff = min(backoff * 2, 60)
            except Exception as e:
                log.warning("offline (%s); %d waiting", e, len(self.q))
                self._save_pending()
                self._wait(backoff); backoff = min(backoff * 2, 60)

    def _wait(self, s):
        time.sleep(s)

    def _save_pending(self):
        with self.cv:
            keep = [m for m in self.q if m.get("type") in ("crossing", "reset")]
        try:
            if keep:
                self.pending_file.write_text("".join(json.dumps(m) + "\n" for m in keep))
            elif self.pending_file.exists():
                self.pending_file.unlink()
        except OSError:
            log.exception("cannot save pending queue")

    def _load_pending(self):
        if self.pending_file.exists():
            for line in self.pending_file.read_text().splitlines():
                try:
                    self.q.append(json.loads(line))
                except ValueError:
                    pass
