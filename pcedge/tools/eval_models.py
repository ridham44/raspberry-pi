"""Which person/pose and object models fit this PC best? Accuracy on the office validation set + speed.

Ground truth = labels made by YOLO11x / YOLO11x-pose at 1024 px on full-resolution snapshots (finetune/label.py),
20 images per set from the office cameras. So the scores mean "agreement with the big model on our own cameras".

    cabin\\.venv\\Scripts\\python.exe pcedge\\tools\\eval_models.py      -> pcedge/tools/eval_results.json
Runs at low CPU priority so the live cameras keep running.
"""
import json
import os
import time
from pathlib import Path

import psutil

R = Path(__file__).resolve().parents[2]
OUT = Path(__file__).with_name("eval_results.json")
FT = R / "finetune"
CAND = {
    "pose": [R / "cabin/models/yolo11n-pose_office.pt", "yolo11s-pose.pt", "yolo11m-pose.pt"],
    "det": [R / "cabin/models/yolo11n_office.pt", "yolo11s.pt", "yolo11m.pt"],
}


def main():
    p = psutil.Process()
    p.nice(psutil.IDLE_PRIORITY_CLASS if os.name == "nt" else 19)
    import torch
    torch.set_num_threads(4)
    from ultralytics import YOLO
    os.chdir(R / "pcedge" / "tools")                       # downloaded weights land here (gitignored)
    res = json.loads(OUT.read_text()) if OUT.exists() else {}
    for task, models in CAND.items():
        for m in models:
            name = Path(m).name
            if f"{task}:{name}" in res:
                continue
            model = YOLO(str(m))
            t = time.time()
            v = model.val(data=str(FT / f"{task}.yaml"), imgsz=640, batch=1, device="cpu", workers=0, plots=False,
                          verbose=False, project=str(R / "pcedge/tools/runs"), name=f"{task}_{Path(name).stem}", exist_ok=True)
            box = v.box
            r = {"box_map50": round(float(box.map50), 3), "box_map50_95": round(float(box.map), 3),
                 "ms_per_image": round(sum(v.speed.values()), 1), "params_m": round(sum(x.numel() for x in model.model.parameters()) / 1e6, 1),
                 "eval_s": round(time.time() - t)}
            if task == "pose":
                r.update(pose_map50=round(float(v.pose.map50), 3), pose_map50_95=round(float(v.pose.map), 3))
            res[f"{task}:{name}"] = r
            OUT.write_text(json.dumps(res, indent=2))
            print(task, name, r, flush=True)


if __name__ == "__main__":
    main()
