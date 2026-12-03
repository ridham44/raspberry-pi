"""Preliminary run (day 1): baseline vs fine-tuned on the held-out rounds 1-2. Final run tomorrow uses all data."""
import json, os, sys, time
from pathlib import Path
from ultralytics import YOLO

O = Path(r"D:/Work24/RASPI2/finetune"); M = r"D:/Work24/RASPI2/cabin/models"
os.chdir(O)
names = YOLO(f"{M}/yolo11n.pt").names
(O / "det.yaml").write_text(f"path: {(O / 'ds/det').as_posix()}\ntrain: images/train\nval: images/val\nnames:\n" +
                            "".join(f"  {i}: {n}\n" for i, n in names.items()))
(O / "pose.yaml").write_text(f"path: {(O / 'ds/pose').as_posix()}\ntrain: images/train\nval: images/val\n"
                             "kpt_shape: [17, 3]\nflip_idx: [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]\nnames:\n  0: person\n")
res = {}


def ev(tag, weights, data):
    m = YOLO(weights).val(data=data, imgsz=640, batch=8, device="cpu", conf=0.001, plots=False, verbose=False,
                          project=str(O / "runs"), name=f"val_{tag}", exist_ok=True)
    b = m.box
    res[tag] = {"P": round(float(b.mp), 3), "R": round(float(b.mr), 3), "mAP50": round(float(b.map50), 3), "mAP50-95": round(float(b.map), 3)}
    print("EVAL", tag, res[tag], flush=True)
    (O / "prelim_results.json").write_text(json.dumps(res, indent=1))


ev("pose_before", f"{M}/yolo11n-pose.pt", "pose.yaml")
ev("det_before", f"{M}/yolo11n.pt", "det.yaml")
t = time.time()
YOLO(f"{M}/yolo11n-pose.pt").train(data="pose.yaml", imgsz=640, epochs=40, patience=40, batch=8, workers=2, device="cpu",
                                   project=str(O / "runs"), name="pose_prelim", exist_ok=True, lr0=0.002, warmup_epochs=2,
                                   close_mosaic=8, plots=False, verbose=False)
print(f"TRAINED pose in {(time.time() - t) / 60:.0f} min", flush=True)
ev("pose_after", str(O / "runs/pose_prelim/weights/best.pt"), "pose.yaml")
