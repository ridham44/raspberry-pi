"""Fine-tune the Pi's models (yolo11n, yolo11n-pose) on the office cameras (teacher labels, 704x576 views).
Final run: trains on train+val (all data); val metrics are therefore optimistic, use last.pt."""
import sys, os
from pathlib import Path
from ultralytics import YOLO
O, M, task = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
os.chdir(O)
names = YOLO(f"{M}/yolo11n.pt").names
if task == "det":
    (O / "det.yaml").write_text(f"path: {(O / 'ds/det').as_posix()}\ntrain: [images/train, images/val]\nval: images/val\nnames:\n" +
                                "".join(f"  {i}: {n}\n" for i, n in names.items()))
    model, data = YOLO(f"{M}/yolo11n.pt"), "det.yaml"
else:
    (O / "pose.yaml").write_text(f"path: {(O / 'ds/pose').as_posix()}\ntrain: [images/train, images/val]\nval: images/val\n"
                                 "kpt_shape: [17, 3]\nflip_idx: [0, 2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 14, 13, 16, 15]\nnames:\n  0: person\n")
    model, data = YOLO(f"{M}/yolo11n-pose.pt"), "pose.yaml"
model.train(data=data, imgsz=640, epochs=100, patience=30, batch=8, workers=2, device="cpu", project=str(O / "runs"),
            name=task, exist_ok=True, lr0=0.002, warmup_epochs=2, close_mosaic=10, plots=False, verbose=False)
print("TRAINED", task, flush=True)
