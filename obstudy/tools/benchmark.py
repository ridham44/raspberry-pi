"""Measure analysis speed and memory per backend on real frames.

    python tools/benchmark.py --images ../finetune/ds/pose/images/val          # all backends
    python tools/benchmark.py --images DIR --backend openvino --frames 30

Each backend runs in its own process so memory numbers do not mix. Reports, per analysed frame:
pose+track ms, object model ms, and the frame rate with the object model every `objects_every` frames.
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def one(backend, images, frames, objects_every):
    import cv2
    import psutil
    from common.config import load_config, resolve
    from vision import device, models
    cfg = load_config()
    vc = cfg["vision"]
    dev = device.detect(backend)
    proc = psutil.Process(os.getpid())
    t = time.time()
    pose = models.load(vc["pose_model"], "pose", dev["backend"], vc["imgsz"])
    obj = models.load(vc["object_model"], "detect", dev["backend"], vc["imgsz"])
    load_s = time.time() - t
    files = sorted(p for p in Path(images).glob("*.jpg"))
    imgs = [cv2.imread(str(p)) for p in files[:max(frames, 1)]]
    tracker = str(resolve(vc["tracker"]))
    kw = dict(imgsz=vc["imgsz"], device=dev["device"], verbose=False)
    for im in imgs[:3]:                                   # warm-up
        pose.track(im, persist=True, tracker=tracker, classes=[0], **kw)
        obj.predict(im, **kw)
    tp, to = [], []
    for i in range(frames):
        im = imgs[i % len(imgs)]
        a = time.perf_counter(); pose.track(im, persist=True, tracker=tracker, classes=[0], **kw); tp.append(time.perf_counter() - a)
        a = time.perf_counter(); obj.predict(im, **kw); to.append(time.perf_counter() - a)
    mp, mo = sum(tp) / len(tp) * 1000, sum(to) / len(to) * 1000
    per_frame = mp + mo / objects_every
    mi = proc.memory_info()
    return {"backend": dev["backend"], "device": dev["label"], "load_s": round(load_s, 1),
            "frame_size": f"{imgs[0].shape[1]}x{imgs[0].shape[0]}", "frames": frames,
            "pose_track_ms": round(mp), "objects_ms": round(mo), "ms_per_frame": round(per_frame),
            "max_fps": round(1000 / per_frame, 1), "ram_mb": round(mi.rss / 2**20),
            "peak_ram_mb": round(getattr(mi, "peak_wset", mi.rss) / 2**20)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True)
    ap.add_argument("--backend", default="all")
    ap.add_argument("--frames", type=int, default=30)
    ap.add_argument("--objects-every", type=int, default=3)
    ap.add_argument("--child", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.child:
        print("RESULT " + json.dumps(one(a.backend, a.images, a.frames, a.objects_every)), flush=True)
        return
    rows = []
    for b in (["pytorch", "onnx", "openvino"] if a.backend == "all" else [a.backend]):
        print(f"--- {b} ...", flush=True)
        out = subprocess.run([sys.executable, __file__, "--child", "--backend", b, "--images", a.images,
                              "--frames", str(a.frames), "--objects-every", str(a.objects_every)],
                             capture_output=True, text=True)
        line = next((l for l in out.stdout.splitlines() if l.startswith("RESULT ")), None)
        if line is None:
            print(out.stdout[-1500:], out.stderr[-1500:])
            continue
        r = json.loads(line[7:]); rows.append(r)
        print(json.dumps(r), flush=True)
    if rows:
        print(f"\n{'backend':<9} {'pose+track':>10} {'objects':>8} {'ms/frame':>9} {'max fps':>8} {'RAM MB':>7} {'peak':>6}")
        for r in rows:
            print(f"{r['backend']:<9} {r['pose_track_ms']:>8} ms {r['objects_ms']:>5} ms {r['ms_per_frame']:>6} ms"
                  f" {r['max_fps']:>8} {r['ram_mb']:>7} {r['peak_ram_mb']:>6}")
        print(f"(object model every {a.objects_every} frames; {rows[0]['frame_size']} frames; {rows[0]['device'].split(' (')[0]})")


if __name__ == "__main__":
    main()
