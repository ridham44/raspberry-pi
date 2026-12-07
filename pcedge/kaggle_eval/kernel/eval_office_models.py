"""Which YOLO11 size is most accurate on the office cameras? (Kaggle, CPU)

Test set: fresh NVR snapshots taken 7 Dec 2026, never used for training.
Reference labels: YOLO11x + YOLO11x-pose at 1024 px on the full-resolution snapshot (same method as the training labels).
Candidates are scored on the 704x576 picture the PC analyses, at 640 px (the live setting).
So the score means "agreement with the big model on our own cameras".
"""
import json
import subprocess
import sys
import time
from pathlib import Path

subprocess.run([sys.executable, "-m", "pip", "install", "-q", "ultralytics"], check=True)  # not preinstalled on Kaggle

import cv2  # noqa: E402
from ultralytics import YOLO  # noqa: E402

RAW = next(p.parent for p in Path("/kaggle/input").rglob("ch08_t*.jpg"))  # dataset folder layout varies
IN = Path("/kaggle/input")
W = Path("/kaggle/working")
DS = W / "ds"
KEEP = {"person", "chair", "couch", "laptop", "tv", "keyboard", "mouse", "cell phone", "bottle", "cup", "backpack",
        "handbag", "book", "potted plant", "refrigerator", "microwave", "clock", "suitcase", "dining table"}
office = {p.name: p for p in IN.rglob("*_office.pt")}
print("test images:", len(list(RAW.glob("*.jpg"))), "| office models:", list(office), flush=True)

# ---------------------------------------------------------------- 1. reference labels from the big models
td, tp = YOLO("yolo11x.pt"), YOLO("yolo11x-pose.pt")
for t in ("det", "pose"):
    (DS / t / "images" / "test").mkdir(parents=True, exist_ok=True)
    (DS / t / "labels" / "test").mkdir(parents=True, exist_ok=True)
t0, n_people, n_obj = time.time(), 0, 0
for f in sorted(RAW.glob("*.jpg")):
    im = cv2.imread(str(f))
    if im is None or im.std() < 5:                     # broken or blank picture
        continue
    small = cv2.resize(im, (704, 576), interpolation=cv2.INTER_AREA)
    d = td.predict(im, imgsz=1024, conf=0.35, verbose=False)[0]
    p = tp.predict(im, imgsz=1024, conf=0.35, verbose=False)[0]
    det = [f"{int(c)} " + " ".join(f"{v:.5f}" for v in b)
           for b, c in zip(d.boxes.xywhn.numpy(), d.boxes.cls.numpy()) if td.names[int(c)] in KEEP]
    pose = []
    if p.keypoints is not None:
        for b, kx, kc in zip(p.boxes.xywhn.numpy(), p.keypoints.xyn.numpy(), p.keypoints.conf.numpy()):
            k = " ".join(f"{x:.5f} {y:.5f} 2" if cf > 0.5 else "0 0 0" for (x, y), cf in zip(kx, kc))
            pose.append("0 " + " ".join(f"{v:.5f}" for v in b) + " " + k)
    n_people += len(pose); n_obj += len(det)
    for t, L in (("det", det), ("pose", pose)):
        cv2.imwrite(str(DS / t / "images" / "test" / f.name), small, [cv2.IMWRITE_JPEG_QUALITY, 92])
        (DS / t / "labels" / "test" / f"{f.stem}.txt").write_text("\n".join(L))
n_img = len(list((DS / "det" / "images" / "test").glob("*.jpg")))
print(f"labelled {n_img} images: {n_people} people, {n_obj} objects in {time.time() - t0:.0f}s", flush=True)

names = "\n".join(f"  {i}: {n}" for i, n in td.names.items())
(W / "det.yaml").write_text(f"path: {DS / 'det'}\ntrain: images/test\nval: images/test\nnames:\n{names}\n")
(W / "pose.yaml").write_text(f"path: {DS / 'pose'}\ntrain: images/test\nval: images/test\nkpt_shape: [17, 3]\n"
                             "flip_idx: [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]\nnames:\n  0: person\n")

# ---------------------------------------------------------------- 2. score the candidates
CAND = {"pose": [office.get("yolo11n-pose_office.pt"), "yolo11n-pose.pt", "yolo11s-pose.pt", "yolo11m-pose.pt"],
        "det": [office.get("yolo11n_office.pt"), "yolo11n.pt", "yolo11s.pt", "yolo11m.pt"]}
FOCUS = ["person", "laptop", "chair", "tv", "keyboard", "mouse", "cell phone", "bottle", "backpack"]
res = {"test_images": n_img, "people_labelled": n_people, "objects_labelled": n_obj, "models": {}}
for task, models in CAND.items():
    for m in models:
        if m is None:
            continue
        model = YOLO(str(m))
        name = Path(str(m)).name
        t = time.time()
        v = model.val(data=str(W / f"{task}.yaml"), split="val", imgsz=640, batch=8, device="cpu", workers=2,
                      plots=False, verbose=False, project=str(W / "runs"), name=f"{task}_{Path(name).stem}", exist_ok=True)
        r = {"task": task, "params_m": round(sum(x.numel() for x in model.model.parameters()) / 1e6, 1),
             "box_P": round(float(v.box.mp), 3), "box_R": round(float(v.box.mr), 3),
             "box_map50": round(float(v.box.map50), 3), "box_map50_95": round(float(v.box.map), 3),
             "kaggle_cpu_ms_per_img": round(v.speed["inference"], 1), "eval_s": round(time.time() - t)}
        if task == "pose":
            r.update(pose_map50=round(float(v.pose.map50), 3), pose_map50_95=round(float(v.pose.map), 3))
        else:                                                                # per-class AP50 for office objects
            idx = list(v.box.ap_class_index)
            r["ap50_by_class"] = {model.names[c]: round(float(v.box.ap50[idx.index(c)]), 3)
                                  for c in idx if model.names[c] in FOCUS}
        res["models"][f"{task}:{name}"] = r
        print(task, name, json.dumps(r), flush=True)
        (W / "results.json").write_text(json.dumps(res, indent=2))
print("done")
