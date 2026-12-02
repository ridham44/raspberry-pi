#!/usr/bin/env python3
"""Phase 3 benchmark: candidate PPE + clothing models on real camera frames (Pi 5 CPU).

Stop the cabin-monitor service first (it holds the camera):
    sudo systemctl stop cabin-monitor
    venv/bin/python bench_models.py [--frames 3] [--runs 8]
Writes bench/frames/*.jpg, bench/<model>_*.jpg (annotated) and bench/results.json.
"""
import argparse
import gc
import json
import os
import statistics
import time
from pathlib import Path

import cv2
import numpy as np
import psutil

BASE = Path(__file__).resolve().parent
OUT = BASE / "bench"
CAND = BASE / "models" / "candidates"
proc = psutil.Process()


def temp():
    try:
        return int(Path("/sys/class/thermal/thermal_zone0/temp").read_text()) / 1000
    except Exception:
        return 0.0


def rss():
    return proc.memory_info().rss / 2**20


def capture(n):
    from picamera2 import Picamera2
    cam = Picamera2()
    cam.configure(cam.create_video_configuration(main={"size": (960, 720), "format": "RGB888"},
                                                 raw={"size": (1296, 972)}))
    cam.start()
    time.sleep(2)                                   # auto exposure / white balance settle
    frames = []
    for i in range(n):
        f = cam.capture_array()
        frames.append(f)
        cv2.imwrite(str(OUT / "frames" / f"frame{i}.jpg"), f)
        time.sleep(1)
    cam.stop(); cam.close()
    return frames


def timed(fn, runs):
    fn()                                            # warm-up
    ts = []
    for _ in range(runs):
        t = time.perf_counter(); fn(); ts.append((time.perf_counter() - t) * 1000)
    return {"median_ms": round(statistics.median(ts), 1), "min_ms": round(min(ts), 1), "max_ms": round(max(ts), 1)}


def person_crops(frames):
    from ultralytics import YOLO
    m = YOLO(str(BASE / "models/yolo11n.pt"))
    crops = []
    for f in frames:
        r = m(f, classes=[0], conf=0.4, verbose=False)[0]
        for b in r.boxes.xyxy.cpu().numpy().astype(int):
            x1, y1, x2, y2 = b
            if (x2 - x1) >= 40 and (y2 - y1) >= 40:          # tiny boxes are useless for clothing
                crops.append(f[max(0, y1):y2, max(0, x1):x2].copy())
    del m; gc.collect()
    return crops


def bench_yolo(name, path, frames, runs, imgsz=640, task=None):
    from ultralytics import YOLO
    gc.collect(); r0, t0 = rss(), temp()
    m = YOLO(str(path), task=task) if task else YOLO(str(path))
    load_mb = rss() - r0
    res = {"file": path.name, "size_mb": round(path.stat().st_size / 2**20, 1), "task": m.task,
           "classes": list(m.names.values()), "imgsz": imgsz, "load_rss_mb": round(load_mb, 1)}
    res["latency"] = timed(lambda: m(frames[0], imgsz=imgsz, verbose=False), runs)
    dets = []
    for i, f in enumerate(frames):
        r = m(f, imgsz=imgsz, conf=0.25, verbose=False)[0]
        dets.append([(m.names[int(c)], round(float(s), 2)) for c, s in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist())])
        cv2.imwrite(str(OUT / f"{name}_{i}.jpg"), r.plot())
    res["detections_conf>=0.25"] = dets
    res["peak_rss_mb"], res["temp_start"], res["temp_end"] = round(rss(), 1), t0, temp()
    del m; gc.collect()
    return res


def bench_segformer(crops, frames, runs):
    import torch
    from transformers import SegformerForSemanticSegmentation
    gc.collect(); r0, t0 = rss(), temp()
    path = CAND / "segformer_b0"
    model = SegformerForSemanticSegmentation.from_pretrained(str(path)).eval()
    labels = model.config.id2label
    mean, std = np.array([0.485, 0.456, 0.406]), np.array([0.229, 0.224, 0.225])

    def run(img, size):
        x = cv2.resize(cv2.cvtColor(img, cv2.COLOR_BGR2RGB), (size, size)).astype(np.float32) / 255.0
        x = torch.from_numpy(((x - mean) / std).transpose(2, 0, 1)[None].astype(np.float32))
        with torch.inference_mode():
            lg = model(pixel_values=x).logits                      # 1 x 18 x size/4 x size/4
        return lg.argmax(1)[0].numpy()

    res = {"file": "segformer_b0/model.safetensors", "size_mb": round((path / "model.safetensors").stat().st_size / 2**20, 1),
           "classes": list(labels.values()), "load_rss_mb": round(rss() - r0, 1), "threads": torch.get_num_threads()}
    sample = crops[0] if crops else frames[0]
    for size in (256, 384, 512):
        res[f"latency_{size}"] = timed(lambda: run(sample, size), runs)
    found = []
    for i, c in enumerate(crops[:6]):
        seg = run(c, 384)
        u, n = np.unique(seg, return_counts=True)
        found.append({labels[int(k)]: round(v / seg.size, 3) for k, v in zip(u, n) if v / seg.size > 0.01})
        pal = np.random.default_rng(1).integers(0, 255, (len(labels), 3), dtype=np.uint8)
        vis = cv2.resize(pal[seg], (c.shape[1], c.shape[0]), interpolation=cv2.INTER_NEAREST)
        cv2.imwrite(str(OUT / f"segformer_{i}.jpg"), np.hstack([c, cv2.addWeighted(c, 0.4, vis, 0.6, 0)]))
    res["crop_class_fractions_384"] = found
    res["peak_rss_mb"], res["temp_start"], res["temp_end"] = round(rss(), 1), t0, temp()
    del model; gc.collect()
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=int, default=3)
    ap.add_argument("--runs", type=int, default=8)
    ap.add_argument("--from-dir", help="use saved jpgs instead of the camera")
    ap.add_argument("--only", help="comma list of model names to run (e.g. cloth_df2_v8s_seg,segformer)")
    a = ap.parse_args()
    (OUT / "frames").mkdir(parents=True, exist_ok=True)
    if a.from_dir:
        frames = [cv2.imread(str(p)) for p in sorted(Path(a.from_dir).glob("*.jpg"))]
    else:
        frames = capture(a.frames)
    import torch
    out = {"time": time.strftime("%Y-%m-%d %H:%M:%S"), "torch_threads": torch.get_num_threads(),
           "cv2": cv2.__version__, "frames": len(frames), "temp_start": temp(), "models": {}}
    crops = person_crops(frames)
    out["person_crops"] = len(crops)
    for i, c in enumerate(crops):
        cv2.imwrite(str(OUT / "frames" / f"crop{i}.jpg"), c)
    jobs = [("yolo11n_objects", BASE / "models/yolo11n.pt", 640, None),      # reference for existing load
            ("ppe_tanishjain9_v8n", CAND / "ppe_tanishjain9_v8n.pt", 640, None),
            ("ppe_sh17_v8n", CAND / "ppe_sh17_v8n.pt", 640, None),
            ("ppe_sh17_v9t", CAND / "ppe_sh17_v9t.pt", 640, None),
            ("ppe_kerem_hardhat_v8n", CAND / "ppe_kerem_hardhat_v8n.pt", 640, None),
            ("cloth_df2_v8s_seg", CAND / "cloth_df2_v8s_seg.pt", 640, None)]
    only = set(a.only.split(",")) if a.only else None
    for name, path, sz, task in jobs:
        if only and name not in only:
            continue
        print("==", name, flush=True)
        try:
            out["models"][name] = bench_yolo(name, path, frames, a.runs, sz, task)
            if name.startswith("cloth") and crops:            # on person crops too (how we would use it)
                from ultralytics import YOLO
                m = YOLO(str(path))
                out["models"][name]["crop_320_latency"] = timed(lambda: m(crops[0], imgsz=320, verbose=False), a.runs)
                out["models"][name]["crop_detections"] = [
                    [(m.names[int(c)], round(float(s), 2)) for c, s in
                     zip(*(lambda r: (r.boxes.cls.tolist(), r.boxes.conf.tolist()))(m(c, imgsz=320, conf=0.25, verbose=False)[0]))]
                    for c in crops[:6]]
                del m
        except Exception as e:
            out["models"][name] = {"error": repr(e)[:300]}
        print(json.dumps(out["models"][name].get("latency", out["models"][name]))[:200], flush=True)
    print("== segformer_b0", flush=True)
    try:
        if only and "segformer" not in only:
            raise SystemExit
        out["models"]["cloth_segformer_b0"] = bench_segformer(crops, frames, a.runs)
    except SystemExit:
        pass
    except Exception as e:
        out["models"]["cloth_segformer_b0"] = {"error": repr(e)[:300]}
    out["temp_end"], out["sys_mem_avail_mb"] = temp(), round(psutil.virtual_memory().available / 2**20)
    (OUT / "results.json").write_text(json.dumps(out, indent=1))
    print("saved", OUT / "results.json")


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "4")
    main()
