"""Serve this Windows laptop's webcam as MJPEG over HTTP.

Stream URL:  http://<laptop-ip>:8081/video     (preview page: http://<laptop-ip>:8081/)
Usage:       python webcam_stream.py [--camera 0] [--width 640] [--height 480] [--fps 10] [--quality 70]
"""
import argparse
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2

p = argparse.ArgumentParser()
p.add_argument("--camera", type=int, default=0)
p.add_argument("--width", type=int, default=640)
p.add_argument("--height", type=int, default=480)
p.add_argument("--fps", type=float, default=10)
p.add_argument("--quality", type=int, default=70)
p.add_argument("--port", type=int, default=8081)
args = p.parse_args()

cond = threading.Condition()
latest = {"jpg": None, "seq": 0}


def capture():
    while True:
        cap = cv2.VideoCapture(args.camera, cv2.CAP_DSHOW)
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, args.width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, args.height)
        if not cap.isOpened():
            print("Cannot open webcam, retrying in 3 s...")
            time.sleep(3)
            continue
        print(f"Webcam {args.camera} opened")
        while True:
            t = time.time()
            ok, frame = cap.read()
            if not ok:
                print("Webcam read failed, reopening...")
                break
            if frame.shape[1] != args.width:
                frame = cv2.resize(frame, (args.width, args.height))
            jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, args.quality])[1].tobytes()
            with cond:
                latest["jpg"] = jpg
                latest["seq"] += 1
                cond.notify_all()
            time.sleep(max(0, 1 / args.fps - (time.time() - t)))
        cap.release()
        time.sleep(1)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            body = b"<html><body style='background:#111'><img src='/video'></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path != "/video":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        print(f"Client connected: {self.client_address[0]}")
        last = -1
        try:
            while True:
                with cond:
                    cond.wait_for(lambda: latest["seq"] != last, timeout=5)
                    last, jpg = latest["seq"], latest["jpg"]
                if jpg:
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                     + str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            print(f"Client disconnected: {self.client_address[0]}")

    def log_message(self, *a):
        pass


threading.Thread(target=capture, daemon=True).start()
print(f"Serving MJPEG on http://0.0.0.0:{args.port}/video  (Ctrl+C to stop)")
ThreadingHTTPServer(("0.0.0.0", args.port), Handler).serve_forever()
