"""Resume runs/pose_prelim after the repo moved D:/RASPI2 -> D:/Work24/RASPI2, then run the pose_after eval."""
import json, os, time
from pathlib import Path
import torch
from ultralytics import YOLO

O = Path(r"D:/Work24/RASPI2/finetune"); os.chdir(O)
last = O / "runs/pose_prelim/weights/last.pt"
ck = torch.load(last, map_location="cpu", weights_only=False)
a = ck["train_args"]
for k in ("model", "data", "project", "save_dir"):
    if isinstance(a.get(k), str):
        a[k] = a[k].replace("D:/RASPI2", "D:/Work24/RASPI2").replace("D:\RASPI2", "D:\Work24\RASPI2")
a["data"] = str(O / "pose.yaml"); a["project"] = str(O / "runs"); a["save_dir"] = str(O / "runs/pose_prelim")
torch.save(ck, last)
print("patched args:", {k: a[k] for k in ("model", "data", "project", "epochs")}, flush=True)
t = time.time()
YOLO(str(last)).train(resume=True)
print(f"TRAINED pose in {(time.time() - t) / 60:.0f} min", flush=True)
m = YOLO(str(O / "runs/pose_prelim/weights/best.pt")).val(data="pose.yaml", imgsz=640, batch=8, device="cpu", conf=0.001,
        plots=False, verbose=False, project=str(O / "runs"), name="val_pose_after", exist_ok=True)
res = json.loads((O / "prelim_results.json").read_text())
b = m.box
res["pose_after"] = {"P": round(float(b.mp), 3), "R": round(float(b.mr), 3), "mAP50": round(float(b.map50), 3), "mAP50-95": round(float(b.map), 3)}
(O / "prelim_results.json").write_text(json.dumps(res, indent=1))
print("EVAL pose_after", res["pose_after"], flush=True)
