# Models in models/ (all run locally on the Pi)

| File | Source | Licence | Used for |
|---|---|---|---|
| yolo11n.pt | Ultralytics | AGPL-3.0 | objects, counting |
| yolo11n-pose.pt | Ultralytics | AGPL-3.0 | people, keypoints, posture, tracking |
| face_landmarker.task | Google MediaPipe | Apache-2.0 | attention, drowsy, talking |
| gesture_recognizer.task | Google MediaPipe | Apache-2.0 | hand gestures |
| movinet_a0_stream.tflite | TensorFlow Hub / Kaggle (Kinetics-600) | Apache-2.0 | activity |
| ppe_sh17_yolov8n.pt | github.com/ahmadmughees/SH17dataset release v1 `yolo8n.pt` | dataset CC BY-NC-SA 4.0 (non-commercial) + Ultralytics AGPL | PPE (17 classes) |
| segformer_b0_clothes/ | huggingface.co/mattmdjaga/segformer_b0_clothes (ATR) | MIT (card) | clothing regions -> colour, sleeves |

Published metrics, SH17 YOLOv8n (val set, 1,620 images): P 67.5, R 53.6, mAP50 58.0, mAP50-95 36.6.
SegFormer-B0 clothes: no metrics published by the author.
Rejected after the Pi test on 26 Nov 2026 (kept in models/candidates/):
- Tanishjain9 v8n (mask 0.46-0.53, never detected glasses)
- keremberke hard-hat (redundant)
- DeepFashion2 v8s-seg (650-1500 ms, found nothing)
| gender/gender_googlenet.onnx | github.com/onnx/models validated/vision/body_analysis/age_gender (sha256 af24a4ea...) | Adience: research / non-commercial | appearance-based gender estimate, face only |
| gender/genderage.onnx | InsightFace buffalo_l via huggingface.co/public-data/insightface (sha256 4fde69b1...) | InsightFace models: non-commercial research | gender estimate (ensemble) |
