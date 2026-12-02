"""Quick check: run the detector on an image (both colour orders) and save an annotated copy.
Usage: python3 test_detect.py ~/RASPI2/photos/test2.jpg"""
import sys
import time

import cv2

from detector import YoloxDetector, draw

img = cv2.imread(sys.argv[1])
if len(sys.argv) > 2 and sys.argv[2] == "rotate":
    img = cv2.rotate(img, cv2.ROTATE_180)
for swap in (False, True):
    det = YoloxDetector("models/yolox_s.onnx", confidence=0.3, swap_rb=swap)
    det.detect(img)  # warm-up
    t = time.time()
    dets = det.detect(img)
    ms = (time.time() - t) * 1000
    print(f"swap_rb={swap}: {ms:.0f} ms ->", [(d["label"], d["conf"]) for d in dets])
    cv2.imwrite(f"detect_test_swap{int(swap)}.jpg", draw(img.copy(), dets))
