# Pi Camera Web App

Live MJPEG view, snapshots, motion detection, a gallery and storage limits for a Raspberry Pi 5.
Open **http://192.168.1.11:8000** in a browser.

## Files
| File | Purpose |
|---|---|
| `app.py` | Flask app: capture thread, motion detection, web routes |
| `config.yaml` | All settings |
| `templates/`, `static/` | Pages and CSS (no external CDNs) |
| `camera-app.service` | systemd unit |
| `install.sh` | Installs apt packages, creates the venv and enables the service |
| `windows/webcam_stream.py` | Serves a Windows laptop webcam as MJPEG on port 8081 |

## Setup (on the Pi)
```bash
cd /home/work24/RASPI2/camera-app
./install.sh
```
This installs `python3-opencv python3-flask python3-yaml python3-numpy python3-picamera2` from apt,
creates `venv/` with `--system-site-packages` (nothing is built with pip), and enables and starts `camera-app.service`.

## Switching the camera source
Edit `config.yaml` → `camera.source`, then run `sudo systemctl restart camera-app`.

| source | Uses |
|---|---|
| `picamera2` | CSI camera (OV5647). Check that it works first with `rpicam-hello --list-cameras`. |
| `usb` | `/dev/video<usb_device>` through OpenCV/V4L2 |
| `stream` | MJPEG over HTTP from `stream_url` (the Windows laptop streamer) |

If the source fails, the live view shows a red error frame, the page shows an error banner, and the app retries every `retry_seconds`.

## Config options
- `camera.width/height/fps`: capture size and rate (default 640x480 at 10 fps).
- `camera.jpeg_quality`: live-view JPEG quality. Lower it to save Wi-Fi bandwidth.
- `motion.enabled`, `motion.draw_boxes`: defaults at startup (both can be toggled on the page).
- `motion.sensitivity`: pixel difference threshold, 0-255. Lower means more sensitive.
- `motion.blur`: Gaussian blur kernel size (odd number).
- `motion.min_area`: minimum changed region in pixels.
- `motion.cooldown_seconds`: minimum time between motion photos.
- `storage.photo_dir`, `max_photos`, `max_mb`, `photo_quality`: when a limit is exceeded, the oldest photos are deleted.
- `server.host/port`

Photos are named `motion_YYYYMMDD_HHMMSS_mmm.jpg` or `snap_...jpg`. Thumbnails are kept in `photos/.thumbs/`.

## Logs and service control
```bash
journalctl -u camera-app -f          # follow logs (journald only; nothing is written to log files)
sudo systemctl status camera-app
sudo systemctl restart camera-app
sudo systemctl disable --now camera-app
```

## Windows laptop webcam streamer
Run these in PowerShell on the laptop:
```powershell
# 1. Install Python 3 from https://www.python.org (tick "Add python.exe to PATH"), then:
python -m pip install opencv-python
# 2. Run (from the folder containing webcam_stream.py):
python webcam_stream.py            # options: --camera 0 --width 640 --height 480 --fps 10 --quality 70 --port 8081
# 3. Allow it through the firewall the first time (run PowerShell as Administrator once):
New-NetFirewallRule -DisplayName "Webcam MJPEG 8081" -Direction Inbound -Protocol TCP -LocalPort 8081 -Action Allow -Profile Any
# 4. Find the laptop IP (put it in config.yaml stream_url):
(Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias Wi-Fi).IPAddress
```
Test it in the laptop's browser at http://localhost:8081/. Then set
`stream_url: "http://<laptop-ip>:8081/video"` on the Pi.
Give the laptop a DHCP reservation in the router so its IP does not change.
