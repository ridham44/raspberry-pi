"""Local web dashboard (FastAPI). Binds to 127.0.0.1 only: the preview never leaves this PC and is never saved."""
import os
import time
from pathlib import Path

import cv2
import psutil
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from vision.pipeline import annotate

STATIC = Path(__file__).parent / "static"


def create_app(state):
    """state: {"cfg", "source", "vision", "device", "started"}"""
    app = FastAPI(title="Team Behaviour Analytics", docs_url=None, redoc_url=None)
    proc = psutil.Process(os.getpid())
    proc.cpu_percent(None)
    ui = {"blur": bool(state["cfg"]["ui"].get("privacy_blur", True))}
    q = int(state["cfg"]["ui"].get("preview_quality", 70))

    @app.get("/")
    def index():
        return FileResponse(STATIC / "live.html")

    @app.get("/api/status")
    def status():
        v = state["vision"]
        res = v.latest()
        return {
            "device": state["device"]["label"],
            "backend": state["device"]["backend"],
            "camera": state["source"].describe(),
            "analysis_fps": round(v.fps, 1),
            "timings_ms": v.timings,
            "people_now": len(res["people"]) if res else 0,
            "objects_now": sorted({o["name"] for o in res["objects"]}) if res else [],
            "paused": v.paused,
            "recording": not v.paused,          # phase 1: analysis runs, but nothing is stored yet
            "stores_data": False,
            "blur": ui["blur"],
            "cpu_percent": round(proc.cpu_percent(None) / psutil.cpu_count(), 1),
            "ram_mb": round(proc.memory_info().rss / 2**20),
            "uptime_s": int(time.time() - state["started"]),
        }

    @app.post("/api/pause")
    def pause():
        state["vision"].paused = True
        return {"paused": True}

    @app.post("/api/resume")
    def resume():
        state["vision"].paused = False
        return {"paused": False}

    @app.post("/api/blur/{on}")
    def blur(on: int):
        ui["blur"] = bool(on)
        return {"blur": ui["blur"]}

    @app.get("/video.mjpg")
    def video():
        def gen():
            last = None
            while True:
                res = state["vision"].latest()
                if res is None or res is last:
                    time.sleep(0.05)
                    if res is None and state["vision"].paused:
                        yield _part(_paused_frame(), q)
                        time.sleep(0.5)
                    continue
                last = res
                yield _part(annotate(res, ui["blur"], state["vision"].fps), q)
        return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame",
                                 headers={"Cache-Control": "no-store"})

    @app.exception_handler(Exception)
    def err(_, exc):
        return JSONResponse({"error": str(exc)[:200]}, status_code=500)

    return app


def _part(img, q):
    jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, q])[1].tobytes()
    return b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n"


def _paused_frame():
    import numpy as np
    f = np.full((360, 640, 3), 30, np.uint8)
    cv2.putText(f, "Analysis paused - nothing is analysed", (90, 185), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (220, 220, 220), 2)
    return f
