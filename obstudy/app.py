"""Team Behaviour Analytics - start the camera, the analysis and the local dashboard.

    python app.py                       # camera from config.yaml / .env
    python app.py --source 0            # laptop webcam
    python app.py --source clip.mp4     # a recorded video
    python app.py --backend pytorch     # force a backend (auto | pytorch | onnx | openvino)
Then open http://127.0.0.1:8080
"""
import argparse
import logging
import signal
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common.config import load_config, redact, setup_logging  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", help="webcam index, video file or rtsp url (overrides config)")
    ap.add_argument("--backend", help="auto | pytorch | onnx | openvino")
    ap.add_argument("--port", type=int)
    a = ap.parse_args()

    cfg = load_config()
    if a.source:
        cfg["camera"]["source"] = a.source
    if a.backend:
        cfg["vision"]["backend"] = a.backend
    if a.port:
        cfg["ui"]["port"] = a.port
    setup_logging(cfg)
    log = logging.getLogger("app")
    if not str(cfg["camera"]["source"]).strip():
        sys.exit("No camera set: put CAMERA_URL in .env, or run with --source 0 (webcam) or --source video.mp4")

    from capture.source import FrameSource
    from vision import device
    from vision.pipeline import VisionWorker
    from ui.server import create_app
    import uvicorn

    dev = device.detect(cfg["vision"].get("backend", "auto"))
    source = FrameSource(cfg["camera"])
    log.info("camera: %s", redact(cfg["camera"]["source"]))
    vision = VisionWorker(cfg, source, dev)
    source.start()
    vision.start()

    state = {"cfg": cfg, "source": source, "vision": vision, "device": dev, "started": time.time()}
    server = uvicorn.Server(uvicorn.Config(create_app(state), host=cfg["ui"].get("host", "127.0.0.1"),
                                           port=int(cfg["ui"].get("port", 8080)), log_level="warning"))

    def shutdown(*_):
        log.info("shutting down")
        server.should_exit = True
    signal.signal(signal.SIGINT, shutdown)
    signal.signal(signal.SIGTERM, shutdown)

    log.info("dashboard: http://%s:%s", cfg["ui"].get("host", "127.0.0.1"), cfg["ui"].get("port", 8080))
    try:
        server.run()
    finally:
        vision.stop()
        source.stop()
        vision.join(timeout=5)
        log.info("stopped")


if __name__ == "__main__":
    main()
