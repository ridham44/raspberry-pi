#!/bin/bash
# Installs Smart Table Monitoring (table state, food, seats, identity, meals) on the Pi.
# Run from the laptop (Git Bash):   bash d:/RASPI2/cabin/deploy_table.sh [pi-address]
# Safe: backs up the Pi's files first, refuses to overwrite files that were changed on the Pi,
# and adds the table settings to the Pi's own cabin.yaml instead of replacing it.
set -euo pipefail
HOST="${1:-pi}"
SSH="ssh -o ConnectTimeout=8 -i $HOME/.ssh/id_ed25519_pi"
[ "$HOST" = "pi" ] || SSH="$SSH -o StrictHostKeyChecking=accept-new"
TARGET=$([ "$HOST" = "pi" ] && echo pi || echo "work24@$HOST")
LOCAL="$(cd "$(dirname "$0")" && pwd)"
REMOTE="RASPI2/cabin"

echo "==> 1. reaching the Pi ($TARGET)"
$SSH "$TARGET" 'hostname; uptime; vcgencmd measure_temp' || { echo "Pi not reachable"; exit 1; }

echo "==> 2. checking the Pi's files were not changed since the laptop copy"
want_cm=$(md5sum "$LOCAL/cabin_monitor.py.bak-before-table" | cut -d' ' -f1)
want_db=$(md5sum "$LOCAL/dashboard.html.bak-before-table" | cut -d' ' -f1)
have=$($SSH "$TARGET" "cd $REMOTE && md5sum cabin_monitor.py dashboard.html" | cut -d' ' -f1 | tr '\n' ' ')
read -r have_cm have_db <<< "$have"
if [ "$have_cm" != "$want_cm" ] || [ "$have_db" != "$want_db" ]; then
  echo "STOP: cabin_monitor.py or dashboard.html on the Pi differs from the version the changes were made on."
  echo "      Pi: $have_cm $have_db   expected: $want_cm $want_db"
  exit 1
fi

echo "==> 3. backup on the Pi"
STAMP=$(date +%Y%m%d_%H%M%S)
$SSH "$TARGET" "cd $REMOTE && mkdir -p backups && tar czf backups/before_table_$STAMP.tgz cabin_monitor.py dashboard.html cabin.yaml reid.py settings_override.yaml 2>/dev/null || tar czf backups/before_table_$STAMP.tgz cabin_monitor.py dashboard.html cabin.yaml reid.py && ls -la backups | tail -2"

echo "==> 4. copying code"
scp -q -i "$HOME/.ssh/id_ed25519_pi" "$LOCAL/cabin_monitor.py" "$LOCAL/dashboard.html" "$LOCAL/table_monitor.py" \
    "$LOCAL/identity.py" "$LOCAL/eating.py" "$LOCAL/reid.py" "$TARGET:$REMOTE/"
$SSH "$TARGET" "mkdir -p $REMOTE/tests $REMOTE/models/face $REMOTE/models/yoloe"
scp -q -i "$HOME/.ssh/id_ed25519_pi" "$LOCAL/tests/test_table_logic.py" "$LOCAL/tests/test_identity_seats.py" \
    "$LOCAL/tests/test_meals.py" "$TARGET:$REMOTE/tests/"

echo "==> 5. copying models (face 39 MB, YOLOE table 28 MB; re-ID and hands are already on the Pi)"
scp -q -i "$HOME/.ssh/id_ed25519_pi" "$LOCAL/models/face/face_detection_yunet_2023mar.onnx" \
    "$LOCAL/models/face/face_recognition_sface_2021dec.onnx" "$TARGET:$REMOTE/models/face/"
scp -q -i "$HOME/.ssh/id_ed25519_pi" "$LOCAL/models/yoloe/yoloe-11s-table.pt" "$TARGET:$REMOTE/models/yoloe/"
$SSH "$TARGET" "cd $REMOTE && ls -la models/face models/yoloe models/reid | grep -E 'onnx|\.pt'"

echo "==> 6. adding table settings to the Pi's cabin.yaml (only if missing)"
$SSH "$TARGET" "cd $REMOTE && grep -q '^table_monitor:' cabin.yaml && echo 'already there' || \
  { printf '\n' >> cabin.yaml; cat >> cabin.yaml; echo added; }" < <(sed -n '/^table_monitor:/,$p' "$LOCAL/cabin.yaml")

echo "==> 7. tests on the Pi (logic + identity + meals)"
$SSH "$TARGET" "cd $REMOTE && for t in test_table_logic test_identity_seats test_meals; do venv/bin/python tests/\$t.py 2>/dev/null | tail -1; done"

echo "==> 8. restarting Cabin Monitor"
$SSH "$TARGET" "sudo systemctl restart cabin-monitor; sleep 45; systemctl is-active cabin-monitor; \
  journalctl -u cabin-monitor --no-pager --since '-60s' | grep -E '\[ok\]|\[--\]|Error|Traceback|TABLE' | tail -20; \
  curl -s localhost:8001/api/tables | head -c 300; echo"
echo "==> done. Open http://<pi-ip>:8001 , draw the table zone in 'Smart table monitoring' and press Save."
