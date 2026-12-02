"""YOLOX object detector (OpenCV DNN, CPU). Model: OpenCV Zoo object_detection_yolox_2022nov.onnx (COCO, 80 classes)."""
import cv2
import numpy as np

COCO = [
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
    "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard",
    "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
    "scissors", "teddy bear", "hair drier", "toothbrush",
]


class YoloxDetector:
    def __init__(self, model_path, input_size=640, confidence=0.5, nms=0.45, swap_rb=False, threads=4):
        cv2.setNumThreads(int(threads))
        self.net = cv2.dnn.readNet(str(model_path))
        self.net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        self.net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
        self.size = int(input_size)
        self.conf = float(confidence)
        self.nms = float(nms)
        self.swap_rb = bool(swap_rb)
        grids, strides = [], []
        for s in (8, 16, 32):
            n = self.size // s
            xv, yv = np.meshgrid(np.arange(n), np.arange(n))
            grids.append(np.stack((xv, yv), 2).reshape(-1, 2))
            strides.append(np.full((n * n, 1), s))
        self.grids = np.concatenate(grids).astype(np.float32)
        self.strides = np.concatenate(strides).astype(np.float32)

    def detect(self, frame):
        """Return list of dicts: {label, conf, box:(x, y, w, h)} in frame pixel coordinates."""
        h, w = frame.shape[:2]
        r = min(self.size / h, self.size / w)
        nh, nw = int(round(h * r)), int(round(w * r))
        img = np.full((self.size, self.size, 3), 114, np.uint8)
        img[:nh, :nw] = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
        if self.swap_rb:
            img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        blob = np.ascontiguousarray(img.transpose(2, 0, 1)[None], dtype=np.float32)
        self.net.setInput(blob)
        out = self.net.forward()[0]  # (8400, 85): cx, cy, w, h, obj, 80 class scores

        out[:, :2] = (out[:, :2] + self.grids) * self.strides
        out[:, 2:4] = np.exp(out[:, 2:4]) * self.strides
        scores = out[:, 4:5] * out[:, 5:]
        cls = scores.argmax(1)
        conf = scores[np.arange(len(cls)), cls]
        keep = conf >= self.conf
        if not keep.any():
            return []
        b, cls, conf = out[keep, :4], cls[keep], conf[keep]
        x = (b[:, 0] - b[:, 2] / 2) / r
        y = (b[:, 1] - b[:, 3] / 2) / r
        bw, bh = b[:, 2] / r, b[:, 3] / r
        boxes = np.stack([x, y, bw, bh], 1)
        idx = cv2.dnn.NMSBoxesBatched(boxes.tolist(), conf.tolist(), cls.tolist(), self.conf, self.nms)
        dets = []
        for i in np.array(idx).flatten():
            bx, by, bw_, bh_ = boxes[i]
            bx, by = max(0, int(bx)), max(0, int(by))
            bw_, bh_ = int(min(bw_, w - bx)), int(min(bh_, h - by))
            dets.append({"label": COCO[int(cls[i])], "conf": round(float(conf[i]), 2), "box": (bx, by, bw_, bh_)})
        return dets


def draw(frame, dets):
    for d in dets:
        x, y, w, h = d["box"]
        cv2.rectangle(frame, (x, y), (x + w, y + h), (255, 160, 0), 2)
        text = f"{d['label']} {int(d['conf'] * 100)}%"
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
        ty = max(th + 4, y)
        cv2.rectangle(frame, (x, ty - th - 6), (x + tw + 6, ty), (255, 160, 0), -1)
        cv2.putText(frame, text, (x + 3, ty - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 1, cv2.LINE_AA)
    return frame
