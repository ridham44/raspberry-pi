#!/bin/bash
# Installs dependencies, creates the venv and enables the camera-app systemd service.
set -euo pipefail
cd "$(dirname "$0")"
APP_DIR="$(pwd)"

echo "==> Installing apt packages"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
    python3-venv python3-opencv python3-flask python3-yaml python3-numpy python3-picamera2

echo "==> Creating venv (with system site packages)"
[ -d venv ] || python3 -m venv --system-site-packages venv
venv/bin/python -c "import cv2, flask, yaml, numpy; print('OpenCV', cv2.__version__, '| Flask OK')"

mkdir -p photos
sudo usermod -aG video "$USER" || true

echo "==> Installing systemd service"
sed "s#/home/work24/RASPI2/camera-app#$APP_DIR#g; s#^User=.*#User=$USER#" camera-app.service \
    | sudo tee /etc/systemd/system/camera-app.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable camera-app
sudo systemctl restart camera-app

echo "==> Done. Open http://$(hostname -I | awk '{print $1}'):8000"
echo "    Logs: journalctl -u camera-app -f"
