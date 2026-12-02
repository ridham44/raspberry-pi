"""Hand-at-mouth detector for the eating logic.

The body-pose model often misplaces the wrist when a forearm points at the camera (hand raised to the
mouth), so this uses the actual hand and face:
  * MediaPipe hand landmarks (from gesture_recognizer.task, already used by Cabin Monitor)
  * YuNet face detector (mouth corners)
Rule: a fingertip / hand point within `near` x face-width of the mouth centre = hand at mouth.
"""
import cv2
import numpy as np


class HandMouth:
    def __init__(self, gesture_task, yunet_path, near=0.55):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision
        self.mp = mp
        self.hands = vision.GestureRecognizer.create_from_options(vision.GestureRecognizerOptions(
            base_options=BaseOptions(model_asset_path=str(gesture_task)), num_hands=2,
            min_hand_detection_confidence=0.4, min_hand_presence_confidence=0.4))
        self.face = cv2.FaceDetectorYN.create(str(yunet_path), "", (320, 320), 0.7, 0.3, 5)
        self.near = near

    def check(self, crop):
        """crop: BGR image of one person (upper body is enough).
        Returns {"hand_at_mouth": bool, "ratio": distance/face-width or None, "face": bool, "hands": n}."""
        out = {"hand_at_mouth": False, "ratio": None, "face": False, "hands": 0}
        if crop is None or crop.shape[0] < 60 or crop.shape[1] < 40:
            return out
        top = crop[: max(60, int(crop.shape[0] * 0.6))]                  # head + chest + raised hands
        h, w = top.shape[:2]
        sc = 480 / max(h, w) if max(h, w) > 480 else 1.0
        img = cv2.resize(top, (int(w * sc), int(h * sc))) if sc != 1.0 else top
        ih, iw = img.shape[:2]
        self.face.setInputSize((iw, ih))
        _, faces = self.face.detect(img)
        if faces is None or not len(faces):
            return out
        f = max(faces, key=lambda r: r[2] * r[3])
        out["face"] = True
        mouth = np.array([(f[10] + f[12]) / 2, (f[11] + f[13]) / 2])      # YuNet: right/left mouth corners
        fw = max(1.0, float(f[2]))
        rgb = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
        res = self.hands.recognize(rgb)
        hands = res.hand_landmarks or []
        out["hands"] = len(hands)
        best = None
        for lm in hands:
            pts = np.array([[p.x * iw, p.y * ih] for p in lm])
            d = float(np.min(np.linalg.norm(pts - mouth, axis=1))) / fw   # closest hand point to the mouth
            best = d if best is None else min(best, d)
        if best is not None:
            out["ratio"] = round(best, 2)
            out["hand_at_mouth"] = best <= self.near
        return out
