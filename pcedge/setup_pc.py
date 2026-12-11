"""Set up this PC to do what the Raspberry Pi did: NVR gateway + per-camera AI slots, same device ids, so the
website (people-counter-swart.vercel.app) works unchanged.

    1. put the keys in the project .env (see README.md for the names)
    2. python pcedge/setup_pc.py
    3. run          (root run.cmd: builds and starts the Node edge app)

Creates (all gitignored): pcedge/nvr.yaml, pcedge/slots/chNN/ (cabin.yaml, cloud.yaml, camera.secret, models link).
Differences from the Pi: OpenVINO models (2x faster on Intel CPUs), the memory-heavy extras (face, gesture,
activity, gender, clothing) off, gateway on 127.0.0.1 (only the tunnel connects), child processes instead of systemd.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import yaml

PC = Path(__file__).resolve().parent
R = PC.parent
CABIN = R / "cabin"
NVR = "192.168.0.200"
NAMES = {1: "Staircase", 2: "Operation", 3: "Hall 2", 4: "Hall 1", 5: "Main entry", 6: "Server room", 7: "Conference",
         8: "Development", 9: "Kitchen", 10: "Corridor", 11: "Development (view 2)"}
OV = R / "obstudy" / "models"               # OpenVINO exports made in obstudy phase 1


def link_dir(link, target):
    """Folder link without admin rights: a junction on Windows, a symlink elsewhere."""
    if link.exists():
        return
    if os.name == "nt":
        subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True)
    else:
        link.symlink_to(target)


def read_env(path):
    """KEY=value lines of the project's .env (the one place all keys are kept)."""
    out = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip("\"'")
    return out


def main():
    E = {**read_env(R / ".env"), **os.environ}
    S = {"supabase_url": E.get("SUPABASE_URL"), "anon_key": E.get("SUPABASE_ANON_KEY"), "nvr_pw": E.get("NVR_PASSWORD"),
         "gateway_key": E.get("DEVICE_KEY_GATEWAY"), "max_ai": E.get("PC_MAX_AI", 2),
         "min_free_mb": E.get("PC_MIN_FREE_MB", 400), "python": E.get("PC_PYTHON", ""),
         "keys": {f"ch{n:02d}": E[f"DEVICE_KEY_CH{n:02d}"] for n in range(1, 12) if E.get(f"DEVICE_KEY_CH{n:02d}")}}
    missing = [k for k, v in (("SUPABASE_URL", "supabase_url"), ("SUPABASE_ANON_KEY", "anon_key"),
                              ("NVR_PASSWORD", "nvr_pw"), ("DEVICE_KEY_GATEWAY", "gateway_key")) if not S[v]]
    if missing:
        sys.exit(f"{R / '.env'}: add {', '.join(missing)}")
    # pose: YOLO11s (body points mAP50 0.79 vs 0.56 for the office n, Kaggle test 7 Dec 2026; on this PC only
    # ~15-45 ms more per frame). Export once: YOLO("yolo11s-pose.pt").export(format="openvino", imgsz=640) in OV.
    # Objects: the office-tuned n (beats the standard s detector on laptops/phones at a third of the cost).
    pose_ov = OV / "yolo11s-pose_openvino_model"
    if not pose_ov.exists():
        pose_ov = OV / "yolo11n-pose_office_openvino_model"
    obj_ov = OV / "yolo11n_office_openvino_model"
    if not pose_ov.exists() or not obj_ov.exists():
        sys.exit("OpenVINO models missing: run  python obstudy/tools/benchmark.py --images finetune/ds/pose/images/val --backend openvino  once")

    base = yaml.safe_load((CABIN / "cabin.yaml").read_text(encoding="utf-8"))
    base["models"].update(pose=str(pose_ov), objects=str(obj_ov))
    for f in ("face", "gesture", "movinet", "ppe", "gender", "clothing"):        # memory-heavy extras off on the PC
        base.setdefault("features", {})[f] = False
    base.setdefault("table_monitor", {}).update(enabled=False, eating_check=False)
    base.setdefault("inventory", {})["enabled"] = False
    base.setdefault("scheduler", {}).update(torch_threads=2)

    overrides = {}
    if (PC / "slot_overrides.yaml").exists():                # per-camera extras (lunch cameras: table monitor, talking)
        overrides = yaml.safe_load((PC / "slot_overrides.yaml").read_text(encoding="utf-8")) or {}

    def merge(dst, src):
        for k, v in src.items():
            if isinstance(v, dict) and isinstance(dst.get(k), dict):
                merge(dst[k], v)
            else:
                dst[k] = v

    cams = []
    for n in range(1, 12):
        key = f"ch{n:02d}"
        d = PC / "slots" / key
        d.mkdir(parents=True, exist_ok=True)
        link_dir(d / "models", CABIN / "models")
        for f in ("tracker.yaml", "tracker_objects.yaml", "dashboard.html"):
            if (CABIN / f).exists():
                shutil.copy2(CABIN / f, d / f)
        c = json.loads(json.dumps(base))
        c["camera"].update(source="rtsp", width=704, height=576, rotate=0,
                           rtsp_url=S.get("rtsp_override", {}).get(key)
                           or f"rtsp://admin:{{password}}@{NVR}:554/cam/realmonitor?channel={n}&subtype=1")
        c.setdefault("server", {})["port"] = 8010 + n
        c["camera_name"] = NAMES[n]
        merge(c, overrides.get(key) or {})
        (d / "cabin.yaml").write_text(f"# PC AI slot for NVR channel {n} ({NAMES[n]}). Generated by pcedge/setup_pc.py.\n"
                                      + yaml.safe_dump(c, sort_keys=False), encoding="utf-8")
        (d / "camera.secret").write_text(S["nvr_pw"])
        dk = S.get("keys", {}).get(key)
        if dk:
            cc = {"supabase_url": S["supabase_url"], "anon_key": S["anon_key"], "device_id": f"nvr-{key}",
                  "device_key": dk, "cabin_url": f"http://localhost:{8010 + n}/api/cabin", "heartbeat_seconds": 20}
            (d / "cloud.yaml").write_text(yaml.safe_dump(cc, sort_keys=False))
        units = [f"cabin-slot@{key}"] + ([f"cabin-slot-sync@{key}"] if dk else [])
        cams.append({"key": key, "name": NAMES[n], "device": f"nvr-{key}", "port": 8010 + n, "units": units,
                     "snapshot": {"url": f"https://{NVR}/cgi-bin/snapshot.cgi?channel={n}", "user": "admin",
                                  "password": S["nvr_pw"]}})

    gw = {"supabase_url": S["supabase_url"], "anon_key": S["anon_key"], "device_id": "work24rspi-nvr",
          "device_key": S["gateway_key"], "units_mode": "process", "slots_dir": str(PC / "slots"),
          "python": S.get("python") or sys.executable, "host": "127.0.0.1", "port": 8003,
          "video_url_file": str(PC / "tunnel-url.txt"), "selection_file": str(PC / "ai_selection.json"),
          "max_ai": int(S.get("max_ai", 2)), "min_free_mb": int(S.get("min_free_mb", 400)),
          "snapshot_every_s": 5, "snapshot_width": 640, "snapshot_workers": 3, "cameras": cams}
    (PC / "nvr.yaml").write_text(yaml.safe_dump(gw, sort_keys=False))
    no_key = [c["key"] for c in cams if len(c["units"]) == 1]
    print(f"ok: {len(cams)} cameras in {PC / 'nvr.yaml'}, slots in {PC / 'slots'}")
    if no_key:
        print(f"note: no device key for {', '.join(no_key)}: AI runs and shows video, but nothing is sent to the dashboard")


if __name__ == "__main__":
    main()
