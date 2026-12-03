"""Teacher labelling: YOLO11x + YOLO11x-pose (1024 px, full-res snapshot) -> labels for the Pi's 704x576 view."""
import cv2, os, sys, time
from pathlib import Path
from ultralytics import YOLO
C, O = Path(sys.argv[1]), Path(sys.argv[2])
os.chdir(O)
tp, td = YOLO("yolo11x-pose.pt"), YOLO("yolo11x.pt")
KEEP = {"person", "chair", "couch", "laptop", "tv", "keyboard", "mouse", "cell phone", "bottle", "cup", "backpack",
        "handbag", "book", "potted plant", "refrigerator", "microwave", "clock", "suitcase", "dining table"}
ROUNDS = [int(x) for x in sys.argv[3].split(",")] if len(sys.argv) > 3 else list(range(1, 41, 4))
VAL = {33, 35, 37, 39}
for t in ("det", "pose"):
    for s in ("train", "val"):
        (O / "ds" / t / "images" / s).mkdir(parents=True, exist_ok=True); (O / "ds" / t / "labels" / s).mkdir(parents=True, exist_ok=True)
n = 0
for r in ROUNDS:
    for ch in range(1, 12):
        if ch == 6:
            continue                                                     # server room camera shows a blank picture
        f = C / f"ch{ch:02d}_r{r:02d}.jpg"
        for _ in range(240):                                             # wait for the collector
            if f.exists() and f.stat().st_size > 10000: break
            time.sleep(5)
        im = cv2.imread(str(f))
        if im is None:
            continue
        split = "val" if r in VAL else "train"
        if any((O / "ds" / "pose" / "labels" / sp_ / f"ch{ch:02d}_r{r:02d}.txt").exists() for sp_ in ("train", "val")):
            continue                                                     # already labelled (resume after a restart)
        small = cv2.resize(im, (704, 576), interpolation=cv2.INTER_AREA)  # exactly what the Pi analyses
        name = f"ch{ch:02d}_r{r:02d}"
        d = td.predict(im, imgsz=1024, conf=0.35, verbose=False)[0]
        p = tp.predict(im, imgsz=1024, conf=0.35, verbose=False)[0]
        lines = []
        for b, c in zip(d.boxes.xywhn.cpu().numpy(), d.boxes.cls.cpu().numpy()):
            if td.names[int(c)] in KEEP:
                lines.append(f"{int(c)} " + " ".join(f"{v:.5f}" for v in b))
        pl = []
        if p.keypoints is not None:
            for b, kx, kc in zip(p.boxes.xywhn.cpu().numpy(), p.keypoints.xyn.cpu().numpy(), p.keypoints.conf.cpu().numpy()):
                k = " ".join(f"{x:.5f} {y:.5f} {2 if cf > 0.5 else 0}" if cf > 0.5 else "0 0 0" for (x, y), cf in zip(kx, kc))
                pl.append("0 " + " ".join(f"{v:.5f}" for v in b) + " " + k)
        for t, L in (("det", lines), ("pose", pl)):
            cv2.imwrite(str(O / "ds" / t / "images" / split / f"{name}.jpg"), small, [cv2.IMWRITE_JPEG_QUALITY, 92])
            (O / "ds" / t / "labels" / split / f"{name}.txt").write_text("\n".join(L))
        n += 1
        print(f"{n} {name} {split}: {len(pl)} people, {len(lines) - len(pl)} objects", flush=True)
print("labelling done", n)
