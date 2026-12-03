#!/bin/bash
# Deploy the office fine-tuned yolo11n / yolo11n-pose to the Pi.
# Model files go to cabin/models (slots/chNN/models is a symlink to it); every cabin.yaml
# (cabin, cabin_picam = template for setup_nvr.py, slots/chNN) is backed up then pointed at them.
# Originals stay in models/ for rollback:  ./deploy_to_pi.sh rollback   (then restart the services)
set -e
HOST=${PI_HOST:-pi}
OUT=/d/Work24/RASPI2/finetune/kaggle/output
R=/home/work24/RASPI2
SSH="ssh -o ConnectTimeout=10 -o BatchMode=yes $HOST"
CFGS='$(ls '$R'/cabin/cabin.yaml '$R'/cabin_picam/cabin.yaml '$R'/slots/*/cabin.yaml 2>/dev/null)'

if [ "$1" = "rollback" ]; then
  $SSH "for f in $CFGS; do [ -f \$f.bak-before-office ] && cp \$f.bak-before-office \$f && echo restored \$f; done"
  exit 0
fi

scp -o ConnectTimeout=10 -o BatchMode=yes "$OUT/yolo11n_office.pt" "$OUT/yolo11n-pose_office.pt" "$HOST:$R/cabin/models/"
$SSH bash -s <<EOF
set -e
for f in $CFGS; do
  [ -f \$f.bak-before-office ] || cp \$f \$f.bak-before-office
  sed -i 's#^\(  pose: \)models/yolo11n-pose.pt#\1models/yolo11n-pose_office.pt#; s#^\(  objects: \)models/yolo11n.pt#\1models/yolo11n_office.pt#' \$f
  echo "\$f: \$(grep -E '^  (pose|objects):' \$f | awk '{print \$2}' | tr '\n' ' ')"
done
cd $R/cabin && venv/bin/python -c "
from ultralytics import YOLO
for p, t in (('models/yolo11n_office.pt', 'detect'), ('models/yolo11n-pose_office.pt', 'pose')):
    m = YOLO(p, task=t); print(p, m.task, len(m.names), 'classes - loads OK')
"
EOF
echo "deployed; restart the running monitors to load the new models"
