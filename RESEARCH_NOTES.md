# Raspberry Pi 5 Cabin Vision System: Capabilities and Setup

*Status as of 26 Nov 2026. Values were measured on the device unless marked "estimate".*

## 1. Summary

A Raspberry Pi 5 with a 5 MP CSI camera runs a set of pre-trained vision models entirely on the device, with no cloud service or API key. The main application, **Cabin Monitor**, detects every person in view and gives each one a persistent ID. It tracks their movement and estimates their posture: sitting, standing, walking, bending or lying. It also infers their activity, such as working on a laptop, eating, drinking, a phone call or typing. It reads attention (looking ahead, away or down), drowsiness (eyes closed), talking and hand gestures. Results appear on a live web dashboard and through a JSON API, and are logged to CSV.

## 2. Hardware

| Component | Details |
|---|---|
| Board | Raspberry Pi 5 Model B Rev 1.1 |
| CPU | Broadcom BCM2712, 4 × Arm Cortex-A76, up to 2.4 GHz |
| RAM | 4 GB LPDDR4X (plus 2 GB swap) |
| Storage / boot drive | SanDisk Cruzer Blade USB flash drive, 28.7 GB, USB 2.0. The Pi boots from it; no microSD card is used. |
| Partitions | `bootfs` FAT32, 512 MB · `rootfs` ext4, about 28 GB (about 21 GB free after setup) |
| Camera | Arducam B0031: **OmniVision OV5647**, 5 MP (2592 × 1944, 10-bit), fixed-focus M12 fisheye lens, NoIR-type colour response |
| Camera connection | MIPI CSI ribbon cable, 22-pin at the Pi 5 end and 15-pin at the camera end, on CAM/DISP port 1 |
| Camera modes | 640×480 @ 58 fps · 1296×972 @ 46 fps (full field of view, binned) · 1920×1080 @ 32 fps (cropped) · 2592×1944 @ 15 fps |
| Alternative camera | Android phone running the **IP Webcam** app (MJPEG over Wi-Fi, 1920×1080), supported as a video source |
| Display | HDMI monitor through micro-HDMI (console and DRM camera preview) |
| Power | Official Raspberry Pi USB-C supply |
| Cooling | **None.** The Pi reaches 82–88 °C under AI load and throttles. An Active Cooler or case with a fan is recommended. |

## 3. Operating system and system configuration

| Item | Value |
|---|---|
| OS | Raspberry Pi OS Lite 64-bit (no desktop), **Debian 13.8 "trixie"** |
| Kernel | 6.18.60+rpt-rpi-2712 |
| Bootloader (EEPROM) | 30 Oct 2026 (latest at the time of setup) |
| Hostname | `work24rspi` (mDNS `work24rspi.local`) |
| User | `work24` (sudo without password) |
| Locale | Asia/Kolkata time zone, US keyboard layout |
| Remote access | SSH with key authentication; VS Code Remote-SSH |

**Network**

| Interface | Address | Notes |
|---|---|---|
| Ethernet `eth0` | 192.168.1.25 (DHCP) | 100 Mbit/s; preferred route |
| Wi-Fi `wlan0` | 192.168.1.39 (DHCP) | "Raidlayer GTPL 100mbps", 2.4 GHz, 98–100% signal near the router |

The client PC must be on the same router. A second router, "Raidlayer gtpl 200mbps 4g", also uses 192.168.1.x but is a separate network.

**Reliability settings applied**
- Wi-Fi power saving off; Wi-Fi connection retries forever
- Sleep and suspend targets masked
- Wi-Fi watchdog: a systemd timer checks the router every minute and restarts Wi-Fi if it's unreachable
- Hardware watchdog: reboots automatically if the system hangs for 15 s
- Persistent system logs (journald, 50 MB cap)
- Only one Wi-Fi profile kept; cloud-init network regeneration disabled
- Camera device-tree overlays: `camera_auto_detect=0`, `dtoverlay=ov5647,cam0`, `dtoverlay=ov5647,cam1`

## 4. Software stack

**System packages**

| Software | Version | Use |
|---|---|---|
| Python | 3.13.5 | runtime |
| rpicam-apps | 1.15.0 | camera tools and preview |
| Picamera2 | 0.3.39 | camera capture from Python |
| OpenCV (python3-opencv) | 4.10.0 | image processing |
| Flask | 3.1.1 | web dashboard and API |
| libgles2 | 1.7.0 | needed by MediaPipe on OS Lite |

**AI environment** (`~/RASPI2/cabin/venv`, about 1.5 GB, uses the system packages)

| Library | Version | Use |
|---|---|---|
| PyTorch | 2.15.0 **+cpu** (CUDA packages deliberately excluded) | backend for Ultralytics |
| Ultralytics | 8.4.219 | YOLO11 detection, pose and tracking (ByteTrack) |
| MediaPipe | 1.2.3 | face landmarks and gesture recognition |
| ai-edge-litert (LiteRT / TFLite) | latest at install | runs MoViNet |

## 5. Pre-trained models (all on the device)

| Model | File | Size | Trained on | Output | Role in the system |
|---|---|---|---|---|---|
| **YOLO11n-pose** | `yolo11n-pose.pt` | 6.3 MB | COCO keypoints | person boxes plus 17 body keypoints | person detection, posture, hand position |
| **ByteTrack** (in Ultralytics) | `tracker.yaml` | – | – | persistent person IDs | tracking and movement |
| **YOLO11n** | `yolo11n.pt` | 5.6 MB | COCO (80 classes) | object boxes | laptop, phone, cup, bottle, book, food, chair near a person |
| **MediaPipe Face Landmarker** | `face_landmarker.task` | 3.8 MB | Google | 478 face points, 52 expression scores, head pose | attention, eyes closed (drowsy), mouth open (talking) |
| **MediaPipe Gesture Recognizer** | `gesture_recognizer.task` | 8.4 MB | Google | 7 hand gestures | thumbs up/down, victory, open palm, pointing up, fist, "I love you" |
| **MoViNet-A0 (stream)** | `movinet_a0_stream.tflite` | 8.0 MB | Kinetics-600 | 600 action classes | activity name (filtered to about 28 office-relevant actions, confidence ≥ 40%) |

A previously used model, YOLOX-S (OpenCV Zoo, 36 MB, COCO), was removed from the Pi; a copy is kept on the PC.

## 6. Applications

### 6.1 Cabin Monitor (main application)
- **Location:** `~/RASPI2/cabin/` (`cabin_monitor.py`, `cabin.yaml`, `tracker.yaml`, `models/`)
- **Runs as:** systemd service `cabin-monitor` (starts at boot, restarts on failure)
- **Dashboard:** `http://192.168.1.25:8001`. Live annotated video, people counters, and a card per person with a live photo and a one-line activity.
- **API:** `GET /api/cabin` (JSON), `GET /video` (MJPEG), `GET /person/<id>.jpg` (person photo)
- **Logs:** `run.log`, `logs/cabin_<date>.log`, `logs/events_<date>.csv` (enter, leave and state-change events)

**Capabilities**

| Capability | How it is derived |
|---|---|
| Count people in the cabin, peak today, visitors today | YOLO11n-pose + ByteTrack; a person counts only after 6 detections |
| Persistent ID, movement trail, time in cabin | ByteTrack (remembers a person for about 30 s) |
| Posture: sitting, standing, walking, bending, lying | keypoint geometry (knee angle, torso angle), chair overlap, movement speed |
| Hand raised | wrist above nose |
| Working on laptop, typing, reading, using a phone | objects near the hands or in front of the person (YOLO11n) |
| Eating, drinking, phone call | wrist at mouth (pose), combined with a cup, bottle or phone near the face; held for 5 s |
| Activity name (typing, texting, yawning, stretching, clapping and so on) | MoViNet-A0 on a per-person crop |
| Looking ahead, away or down; drowsy; talking | MediaPipe Face: head pose, eye-blink and jaw-open expression scores |
| Gestures | MediaPipe Gesture Recognizer |

**Model Manager (scheduling)**
- **IDLE mode** (nobody for 10 s): runs only the person model, once a second.
- **ACTIVE mode:** pose and tracking every frame (capped at 3 fps); objects every 6th frame. Heavy models (face, gesture, MoViNet) run for **one person per frame, in turn**, and only when useful:
  - face only if the person is facing the camera
  - gesture only if the hands are raised
  - MoViNet only if the person isn't walking
- **Thermal control:** at 80 °C or more, heavy models run every second turn; at 86 °C or more they pause, and the frame rate halves.

### 6.2 Earlier applications (`~/RASPI2/camera-app/`)
| Program | Purpose | Status |
|---|---|---|
| `app.py` (port 8000) | web live view, motion and object detection, photo gallery, two-door people IN/OUT counter (line crossing) | needs a model again (its YOLOX model was removed) |
| `detect_video.py` | records 3–5 min videos with object labels drawn in, plus a log | needs a model again |
| `live_monitor.py` | full-screen HDMI preview with a detection overlay (DRM, no desktop needed) | needs a model again |

## 7. Measured performance

| Measurement | Result |
|---|---|
| Cabin Monitor analysis rate | 1.5–2.2 fps (CPU only, no cooling, 82–85 °C) |
| Earlier YOLOX-S detection (OpenCV DNN, 640 px) | 0.55 s per frame cool, 0.8 s hot |
| Video recording with detection overlay (`detect_video.py`) | about 16 fps at 1280×720 |
| Phone camera frame fetch over Wi-Fi | about 0.4 s per 1080p frame |
| Idle temperature / AI-load temperature | 48–60 °C / 82–88 °C (throttles at about 85 °C) |

## 8. Known limitations
- **Heat:** without a fan the CPU throttles, so the frame rate drops and heavy models get paused.
- **Speed:** at about 2 fps, quick actions can be missed and the tracker can lose people briefly. An AI HAT+ (Hailo-8/8L) would allow 20–30+ fps.
- **Camera position:** at desk height, with people facing away or hidden behind chairs and monitors, posture and attention accuracy drop. A high, downward-angled mount is recommended.
- **Camera quality:** the OV5647 is fixed-focus with a colour cast; small objects (snacks, wires) aren't detected reliably.
- **Eating rule:** touching the face can read as "Eating" for a few seconds.
- **MoViNet:** trained on YouTube clips (Kinetics), so it has limited accuracy on office scenes; only high-confidence, whitelisted labels are shown.
- **Network:** the IP address comes from DHCP and can change; a router reservation is recommended.
- **Storage:** a USB 2.0 flash drive is slow; an SSD or NVMe drive would improve reliability and speed.

## 9. Possible next steps
1. Fit an Active Cooler or a case with a fan; consider an AI HAT+ for real-time speed.
2. Mount the camera high, looking down, and consider Camera Module 3 (autofocus) for small objects.
3. Train a custom model for items not in COCO (for example jumper wires and their colours, or broken parts).
4. Add a "table clean or not" check, using a reference image plus object detection.
5. Add hourly and daily occupancy reports, alerts (drowsy, nobody present) and history in the API.
6. Upgrade to YOLO11s or YOLO11m (more accurate) once cooling or acceleration is in place.
