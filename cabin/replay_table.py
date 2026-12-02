#!/usr/bin/env python3
"""Replay tester for Smart Table Monitoring - runs on a laptop, no Pi needed.

Runs the same models as Cabin Monitor (YOLO11n objects, YOLO11n-pose people, optional YOLOE
open-vocabulary food/plate detector) and table_monitor.py on a recorded video or photo folder.

Examples
  # draw the table zone by clicking on the first frame, then run
  python replay_table.py --video clips/scenario_04.mp4 --pick-zone
  # reuse a saved zone, also try YOLOE on the table crop, save annotated video
  python replay_table.py --video clips/s04.mp4 --zone-file zone.json --yoloe --save out/s04.mp4
  # a folder of photos, each held for 1.5 s of "time" (to exercise the smoothing)
  python replay_table.py --images photos/table --pick-zone --hold 1.5

Outputs: printed state timeline, <name>_timeline.csv, <name>_events.json, optional annotated video.
"""
import argparse
import csv
import json
import math
import sys
import time
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import table_monitor as TM  # noqa: E402

YOLOE_PROMPTS = ["plate", "paper plate", "bowl", "cup", "snack", "biscuit", "cracker", "food", "sweet", "fruit",
                 "phone", "laptop", "book", "bottle"]
YOLOE_RENAME = {"phone": "cell phone", "paper plate": "plate"}     # same names as COCO / table_monitor


# ---------------------------------------------------------------- posture (same rules as Cabin Monitor, simplified)
def _angle(a, b, c):
    ba, bc = a - b, c - b
    return math.degrees(math.acos(np.clip(np.dot(ba, bc) / (np.linalg.norm(ba) * np.linalg.norm(bc) + 1e-6), -1, 1)))


def hand_at_mouth(k, kc):
    """Wrist close to the mouth (same idea as Cabin Monitor) -> weak eating hint."""
    if kc[0] < 0.3:
        return False
    sh = np.linalg.norm(k[5] - k[6]) if kc[5] >= 0.3 and kc[6] >= 0.3 else None
    if not sh:
        return False
    mouth = k[0] + np.array([0, sh * 0.15])
    return any(kc[w] >= 0.25 and np.linalg.norm(k[w] - mouth) < sh * 0.55 for w in (9, 10))


def posture(box, k, kc):
    x1, y1, x2, y2 = box
    ok = lambda i: kc[i] >= 0.4
    ratios = [np.linalg.norm(k[n] - k[h]) / max(1.0, float(np.linalg.norm(k[h] - k[s])))
              for s, h, n in ((5, 11, 13), (6, 12, 14)) if ok(s) and ok(h) and ok(n)]
    if ratios and np.median(ratios) < 0.6:              # thighs pointing at the camera = seated (same as Cabin Monitor)
        return "sitting"
    knees = [_angle(k[h], k[n], k[a]) for h, n, a in ((11, 13, 15), (12, 14, 16)) if ok(h) and ok(n) and ok(a)]
    if knees:
        return "sitting" if max(knees) <= 155 else "standing"
    for h, n in ((11, 13), (12, 14)):
        if ok(h) and ok(n):
            th = k[n] - k[h]
            return "sitting" if abs(th[0]) > abs(th[1]) * 0.8 else "standing"
    return "sitting" if (y2 - y1) < (x2 - x1) * 1.6 else "standing"


# ---------------------------------------------------------------- inputs
def frames_from(args):
    if args.video:
        cap = cv2.VideoCapture(args.video)
        fps = cap.get(cv2.CAP_PROP_FPS) or 25
        step = max(1, round(fps / args.fps))
        i = 0
        while True:
            ok, f = cap.read()
            if not ok:
                break
            if i % step == 0:
                yield i / fps, f
            i += 1
    else:
        files = sorted(p for p in Path(args.images).iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
        t = 0.0
        for p in files:
            f = cv2.imread(str(p))
            if f is None:
                continue
            n = max(1, round(args.hold * args.fps))
            for _ in range(n):                     # hold each photo for a while so smoothing can confirm
                yield t, f
                t += 1 / args.fps


def pick_zone(frame):
    pts, disp = [], frame.copy()
    win = "Click table corners, Enter = done, Backspace = undo, Esc = cancel"

    def cb(ev, x, y, *_):
        if ev == cv2.EVENT_LBUTTONDOWN:
            pts.append((x, y))
    cv2.namedWindow(win, cv2.WINDOW_NORMAL)
    cv2.setMouseCallback(win, cb)
    while True:
        disp = frame.copy()
        for i, p in enumerate(pts):
            cv2.circle(disp, p, 5, (0, 255, 255), -1)
            if i:
                cv2.line(disp, pts[i - 1], p, (0, 255, 255), 2)
        if len(pts) > 2:
            cv2.line(disp, pts[-1], pts[0], (0, 255, 255), 1)
        cv2.imshow(win, disp)
        k = cv2.waitKey(30)
        if k in (13, 10) and len(pts) >= 3:
            break
        if k == 8 and pts:
            pts.pop()
        if k == 27:
            sys.exit("cancelled")
    cv2.destroyWindow(win)
    h, w = frame.shape[:2]
    return [[round(x / w, 4), round(y / h, 4)] for x, y in pts]


# ---------------------------------------------------------------- detection
class Detectors:
    def __init__(self, args):
        from ultralytics import YOLO
        self.obj = YOLO(str(HERE / args.objects), task="detect")
        self.pose = YOLO(str(HERE / args.pose), task="pose")
        self.yoloe = None
        if args.yoloe:
            from ultralytics import YOLOE
            if "yoloe" not in Path(args.yoloe_model).name:          # fine-tuned table-items model
                from ultralytics import YOLO
                self.yoloe = YOLO(args.yoloe_model)
            else:
                self.yoloe = YOLOE(args.yoloe_model)
                if "table" not in Path(args.yoloe_model).name:       # plain YOLOE: set the words
                    self.yoloe.set_classes(YOLOE_PROMPTS, self.yoloe.get_text_pe(YOLOE_PROMPTS))
        self.args = args
        self.ms = {}
        self.post_hist = {}                              # track id -> last 5 postures (majority vote)

    def _t(self, name, t0):
        ms = (time.perf_counter() - t0) * 1000
        self.ms[name] = round(ms if name not in self.ms else self.ms[name] * 0.8 + ms * 0.2, 1)

    @staticmethod
    def _dets(res, dx=0, dy=0):
        out = []
        for c, cf, b in zip(res.boxes.cls.tolist(), res.boxes.conf.tolist(), res.boxes.xyxy.cpu().numpy()):
            out.append({"label": res.names[int(c)], "conf": float(cf), "box": [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy]})
        return out

    def run(self, frame, crops):
        a = self.args
        t0 = time.perf_counter()
        objs = self._dets(self.obj(frame, imgsz=640, conf=0.25, verbose=False)[0])
        self._t("objects_full", t0)
        if a.crop:                                        # enlarged table crop: small food becomes bigger
            for _, x1, y1, x2, y2 in crops:
                t0 = time.perf_counter()
                objs += self._dets(self.obj(frame[y1:y2, x1:x2], imgsz=640, conf=0.25, verbose=False)[0], x1, y1)
                self._t("objects_crop", t0)
        if self.yoloe is not None:
            for _, x1, y1, x2, y2 in crops:
                t0 = time.perf_counter()
                for o in self._dets(self.yoloe.predict(frame[y1:y2, x1:x2], imgsz=a.yoloe_imgsz, conf=0.2,
                                                       verbose=False)[0], x1, y1):
                    o["label"] = YOLOE_RENAME.get(o["label"], o["label"])
                    objs.append(o)
                self._t("yoloe_crop", t0)
        objs = nms_merge(objs)
        t0 = time.perf_counter()
        r = self.pose.track(frame, persist=True, tracker="bytetrack.yaml", imgsz=640, conf=0.3, classes=[0],
                            verbose=False)[0]
        self._t("pose+track", t0)
        people = []
        if r.boxes is not None and len(r.boxes):
            kxy = r.keypoints.xy.cpu().numpy()
            kcf = r.keypoints.conf.cpu().numpy() if r.keypoints.conf is not None else np.ones(kxy.shape[:2])
            ids = r.boxes.id.int().tolist() if r.boxes.id is not None else [None] * len(r.boxes)
            for i, (b, cf, tid) in enumerate(zip(r.boxes.xyxy.cpu().numpy(), r.boxes.conf.tolist(), ids)):
                pid = tid if tid is not None else 1000 + i
                h = self.post_hist.setdefault(pid, [])
                h.append(posture(b, kxy[i], kcf[i])); del h[:-5]
                people.append({"id": pid, "box": b.tolist(), "kps": kxy[i],
                               "kconf": kcf[i], "posture": max(set(h), key=h.count), "conf": float(cf),
                               "eating_hint": hand_at_mouth(kxy[i], kcf[i])})
        return objs, people


def nms_merge(dets, iou_thr=0.5):
    """Same object found by full frame + crop + YOLOE -> keep the most confident one per label."""
    def iou(a, b):
        ix = max(0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
        u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - ix * iy
        return ix * iy / u if u > 0 else 0
    keep = []
    for d in sorted(dets, key=lambda d: -d["conf"]):
        if all(not (k["label"] == d["label"] and iou(k["box"], d["box"]) > iou_thr) for k in keep):
            keep.append(d)
    return keep


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--video")
    src.add_argument("--images", help="folder of .jpg/.png")
    ap.add_argument("--zone-file", help="JSON with [[x,y],...] (0-1); written by --pick-zone")
    ap.add_argument("--pick-zone", action="store_true", help="click the table corners on the first frame")
    ap.add_argument("--fps", type=float, default=2.0, help="analysed frames per second (Pi does ~1-3)")
    ap.add_argument("--hold", type=float, default=6.0, help="seconds each photo is held (--images)")
    ap.add_argument("--crop", action="store_true", default=True, help="also run YOLO11n on the enlarged table crop")
    ap.add_argument("--no-crop", dest="crop", action="store_false")
    ap.add_argument("--yoloe", action="store_true", help="also run YOLOE open-vocabulary detector on the table crop")
    ap.add_argument("--yoloe-model", default="yoloe-11s-seg.pt")
    ap.add_argument("--yoloe-imgsz", type=int, default=640)
    ap.add_argument("--objects", default="models/yolo11n.pt")
    ap.add_argument("--pose", default="models/yolo11n-pose.pt")
    ap.add_argument("--rules", help="JSON with rule overrides, e.g. {\"food_conf\":0.3}")
    ap.add_argument("--eating", action="store_true", help="hand-at-mouth check with MediaPipe hands + face (needs mediapipe)")
    ap.add_argument("--reid", action="store_true", help="identify people (same person returning = same Person number)")
    ap.add_argument("--save", help="annotated output video (.mp4)")
    ap.add_argument("--show", action="store_true", help="show a live window while replaying")
    ap.add_argument("--expect", help="expected final state, e.g. FOOD_PRESENT_NO_PERSON (exit code 1 if different)")
    a = ap.parse_args()

    frames = frames_from(a)
    first = next(frames, None)
    if first is None:
        sys.exit("no frames")
    name = Path(a.video or a.images).stem
    zone_path = Path(a.zone_file or f"{name}_zone.json")
    if a.pick_zone:
        zone = pick_zone(first[1])
        zone_path.write_text(json.dumps(zone))
        print(f"zone saved to {zone_path}")
    elif zone_path.exists():
        zone = json.loads(zone_path.read_text())
    else:
        sys.exit("no zone: use --pick-zone or --zone-file")

    events = []
    rules = json.loads(a.rules) if a.rules else {}
    mon = TM.TableMonitor({"tables": [{"id": "table_1", "name": "Table 1", "zone": zone}], "rules": rules},
                          events.append)
    det = Detectors(a)
    hm = None
    if a.eating:
        from eating import HandMouth
        hm = HandMouth(HERE / "models/gesture_recognizer.task", HERE / "models/face/face_detection_yunet_2023mar.onnx")
        print("eating check on: MediaPipe hands + YuNet face")
    idm = None
    if a.reid:
        import logging
        import tempfile
        from identity import IdentityManager
        logging.basicConfig(level=logging.INFO, format="         %(message)s")
        idm = IdentityManager(HERE, tempfile.mkdtemp(prefix="replay_id_"), log=logging.getLogger("id"))
        print("identity on:", "body+clothes" + (" + face" if idm.face else "") + " (gender check needs Cabin Monitor's gender model)")
    h, w = first[1].shape[:2]
    crops = mon.crop_regions(w, h)
    writer, rows, last_state = None, [], None

    def process(t, frame):
        nonlocal writer, last_state
        objs, people = det.run(frame, crops)
        if idm is not None:
            t0 = time.perf_counter()
            for p in people:
                x1, y1, x2, y2 = [int(v) for v in p["box"]]
                p["person_no"] = idm.observe(p["id"], frame[max(0, y1):y2, max(0, x1):x2], t)
            det._t("identity", t0)
        if hm is not None:
            t0 = time.perf_counter()
            for p in people:
                x1, y1, x2, y2 = [int(v) for v in p["box"]]
                res = hm.check(frame[max(0, y1):y2, max(0, x1):x2])
                p["eating_hint"] = p.get("eating_hint", False) or res["hand_at_mouth"]
            det._t("eating", t0)
        s = mon.update(frame, objs, people, t)[0]
        rows.append({"t": round(t - base, 2), "state": s["state"], "confidence": s["confidence"],
                     "food": "|".join(s["food_items"]), "related": "|".join(s["food_related"]),
                     "objects": "|".join(s["other_objects"]), "persons": s["person_count"],
                     "visibility": s["visibility"], "issues": "|".join(s["visibility_issues"]),
                     "raw": "|".join(sorted({o["label"] for o in objs}))})
        if s["state"] != last_state:
            print(f"{t - base:7.1f}s  {TM.LABELS[s['state']]:<36} conf {s['confidence']:.2f}  food={s['food_items']} "
                  f"objects={s['other_objects'] + s['food_related']} persons={s['person_count']}")
            last_state = s["state"]
        if a.save or a.show:
            view = TM.draw_tables(frame.copy(), mon)
            for p in people:
                x1, y1, x2, y2 = map(int, p["box"])
                cv2.rectangle(view, (x1, y1), (x2, y2), (255, 120, 0), 2)
                who = f"Person {p['person_no']}" if p.get("person_no") else f"track {p['id']}"
                cv2.putText(view, f"{who} {p['posture']}", (x1, y1 + 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 120, 0), 1)
            if a.save:
                if writer is None:
                    Path(a.save).parent.mkdir(parents=True, exist_ok=True)
                    writer = cv2.VideoWriter(a.save, cv2.VideoWriter_fourcc(*"mp4v"), a.fps, (w, h))
                writer.write(view)
            if a.show:
                cv2.imshow("table replay", view)
                cv2.waitKey(1)

    base = time.time()                       # replay on the real clock, so logged times are readable
    process(first[0] + base, first[1])
    for t, f in frames:
        process(t + base, f)
    if writer:
        writer.release()

    out_csv, out_ev = Path(f"{name}_timeline.csv"), Path(f"{name}_events.json")
    with out_csv.open("w", newline="") as fh:
        wr = csv.DictWriter(fh, fieldnames=list(rows[0]))
        wr.writeheader(); wr.writerows(rows)
    out_ev.write_text(json.dumps(events, indent=2))
    final = mon.tables[0].state
    seated = mon.tables[0].last.get("seated", [])
    if seated:
        print("\nseated at the table:")
        for r in seated:
            print(f"  {r['person']:<18} total {r['total_s']:>5}s  visits {r['visits']}  "
                  + "  ".join(f"{a}-{b or 'now'}" for a, b in r["sessions"]))
            if r["meal"]:
                mm = r["meal"]
                print(f"  {'':<18} meal: {mm['status']}, started {mm['started']}, last bite {mm['last_bite']}"
                      + (f", finished {mm['finished']}" if mm["finished"] else f", finishes in {mm['finishes_in_s']}s if no more eating")
                      + f", {mm['bites']} bites")
    print(f"\nfinal state: {final}   model ms (smoothed): {det.ms}")
    print(f"timeline -> {out_csv}   events -> {out_ev}" + (f"   video -> {a.save}" if a.save else ""))
    if a.expect:
        ok = final == a.expect
        print("EXPECTED", a.expect, "->", "PASS" if ok else "FAIL")
        sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
