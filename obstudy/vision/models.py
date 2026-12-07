"""Load the pose and object models for the chosen backend.

OpenVINO / ONNX versions are exported from the .pt file once and cached next to it
(models/<name>_openvino_model/, models/<name>.onnx); later starts load the cached copy.
"""
import logging
import time
from pathlib import Path

from common.config import resolve

log = logging.getLogger("models")


def exported_path(pt, backend):
    pt = Path(pt)
    if backend == "openvino":
        return pt.with_name(pt.stem + "_openvino_model")
    if backend == "onnx":
        return pt.with_suffix(".onnx")
    return pt


def load(pt_path, task, backend, imgsz=640):
    from ultralytics import YOLO
    pt = resolve(pt_path)
    if not pt.exists():
        raise FileNotFoundError(f"model not found: {pt}")
    target = exported_path(pt, backend)
    if backend != "pytorch" and not target.exists():
        t = time.time()
        log.info("exporting %s to %s (one-time)...", pt.name, backend)
        extra = {"simplify": True} if backend == "onnx" else {}
        out = YOLO(str(pt), task=task).export(format=backend, imgsz=imgsz, dynamic=False, verbose=False, **extra)
        target = Path(out)
        log.info("exported to %s in %.0fs", target.name, time.time() - t)
    m = YOLO(str(target), task=task)
    log.info("loaded %s (%s)", target.name, backend)
    return m


def set_threads(n):
    if n:
        import torch
        torch.set_num_threads(int(n))
