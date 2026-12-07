"""Camera input: webcam index, RTSP url or video file, in its own thread.

Only the newest frame is kept, so analysis never falls behind a live camera (old frames are skipped).
A dropped RTSP stream or unplugged webcam is reopened automatically.
"""
import logging
import os
import threading
import time
from pathlib import Path

import cv2

from common.config import redact, resolve

log = logging.getLogger("capture")


def classify(source):
    s = str(source).strip()
    if s.isdigit():
        return "webcam", int(s)
    if s.lower().startswith(("rtsp://", "rtsps://", "http://", "https://")):
        return "stream", s
    return "file", str(resolve(s))


class FrameSource(threading.Thread):
    def __init__(self, cam_cfg):
        super().__init__(daemon=True, name="capture")
        self.cfg = cam_cfg
        self.kind, self.target = classify(cam_cfg["source"])
        if self.kind == "file" and not Path(self.target).exists():
            raise FileNotFoundError(f"video file not found: {self.target}")
        self.lock = threading.Lock()
        self.frame, self.seq, self.t_frame = None, 0, 0.0
        self.error, self.connected, self.ended = None, False, False
        self.cam_fps = 0.0
        self._stop = threading.Event()

    # ---------------------------------------------------------------- public
    def latest(self):
        with self.lock:
            return self.frame, self.seq, self.t_frame

    def describe(self):
        return {"kind": self.kind, "source": redact(self.target), "connected": self.connected,
                "error": self.error, "camera_fps": round(self.cam_fps, 1), "ended": self.ended}

    def stop(self):
        self._stop.set()

    # ---------------------------------------------------------------- internals
    def _open(self):
        if self.kind == "webcam":
            api = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY       # DirectShow opens fast on Windows
            return cv2.VideoCapture(self.target, api)
        if self.kind == "stream":
            os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")   # Dahua: TCP is steadier
            ms = int(float(self.cfg.get("timeout_s", 8)) * 1000)   # a frozen stream must not block forever
            return cv2.VideoCapture(self.target, cv2.CAP_FFMPEG,
                                    [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, ms, cv2.CAP_PROP_READ_TIMEOUT_MSEC, ms])
        return cv2.VideoCapture(self.target)

    def _put(self, f):
        w, h = int(self.cfg.get("width") or 0), int(self.cfg.get("height") or 0)
        if w and h and (f.shape[1] != w or f.shape[0] != h):
            f = cv2.resize(f, (w, h), interpolation=cv2.INTER_AREA)
        with self.lock:
            self.frame, self.seq, self.t_frame = f, self.seq + 1, time.time()

    def run(self):
        wait = float(self.cfg.get("reconnect_s", 5))
        while not self._stop.is_set():
            cap = self._open()
            if not cap.isOpened():
                self.connected, self.error = False, f"cannot open {self.kind} {redact(self.target)}"
                log.warning("%s; retrying in %.0fs", self.error, wait)
                self._stop.wait(wait)
                continue
            self.connected, self.error = True, None
            src_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            log.info("%s opened: %s (%.0f fps)", self.kind, redact(self.target), src_fps)
            n, t0, t_play = 0, time.time(), time.time()
            pace = self.kind == "file" and self.cfg.get("file_realtime", True)
            while not self._stop.is_set():
                ok, f = cap.read()
                if not ok or f is None:
                    break
                n += 1
                if time.time() - t0 >= 2:
                    self.cam_fps, n, t0 = n / (time.time() - t0), 0, time.time()
                self._put(f)
                if pace:                                    # play a file at its own speed
                    t_play += 1.0 / src_fps
                    d = t_play - time.time()
                    if d > 0:
                        time.sleep(d)
                    elif d < -1:
                        t_play = time.time()
            cap.release()
            self.connected = False
            if self._stop.is_set():
                break
            if self.kind == "file":
                if self.cfg.get("file_loop", True):
                    log.info("video file ended, starting again")
                    continue
                self.ended = True
                log.info("video file ended")
                break
            self.error = f"{self.kind} stream lost"
            log.warning("%s; reconnecting in %.0fs", self.error, wait)
            self._stop.wait(wait)
