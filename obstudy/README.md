# Team Behaviour Analytics

Turns a cabin camera into anonymous, team-level behaviour data for an organisational-behaviour study
of our own dev team. Runs on a normal PC. No video or images are ever stored.

Status: **phase 1** (camera input, live preview with pose, tracking and objects). Behaviour events,
storage, dashboard pages, analytics and AI reports follow in phases 2 to 7.

## Setup (Windows 10/11)

1. Install **Python 3.12** (64-bit) from python.org; tick "Add python.exe to PATH".
2. In this folder:
   ```
   py -3.12 -m venv .venv
   .venv\Scripts\activate
   pip install -r requirements.txt
   ```
3. Copy `.env.example` to `.env` and set `CAMERA_URL` (the camera password lives only in `.env`).
4. Put the models in `models/` (`yolo11n-pose_office.pt`, `yolo11n_office.pt`; any Ultralytics
   YOLO11 pose / detect model works, set the paths in `config.yaml`).

### NVIDIA GPU (optional)
Install the CUDA build of PyTorch **before** `pip install -r requirements.txt`, e.g.
`pip install torch --index-url https://download.pytorch.org/whl/cu124`. The app detects the GPU at start
and shows it on the Live page. Without a GPU it uses OpenVINO on Intel CPUs (fastest there), else PyTorch.

## Run

```
python app.py                    # camera from .env
python app.py --source 0         # laptop webcam
python app.py --source clip.mp4  # recorded video (loops)
python app.py --backend pytorch  # force auto | pytorch | onnx | openvino
```
Open **http://127.0.0.1:8080**. The dashboard is only reachable from this PC.
The first start with OpenVINO/ONNX exports the models once (about a minute); later starts reuse them.

Measure speed and memory on your PC:
```
python tools/benchmark.py --images <folder of camera snapshots>
```

## Linux
Same steps with `python3 -m venv .venv && source .venv/bin/activate`.

Logs: `logs/obstudy.log`.
