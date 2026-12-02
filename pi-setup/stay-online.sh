#!/bin/bash
# Keep the Raspberry Pi awake and self-recovering. Run with: sudo bash stay-online.sh
set -u

echo "== 1. Block sleep/suspend"
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 && echo ok

echo "== 2. Wi-Fi power saving off (global + every wlan0 profile), retry forever"
printf '[connection]\nwifi.powersave = 2\n' > /etc/NetworkManager/conf.d/99-wifi-powersave-off.conf
nmcli -t -f NAME,TYPE con show | grep ':802-11-wireless$' | cut -d: -f1 | while read -r c; do
  nmcli con modify "$c" 802-11-wireless.powersave 2 connection.autoconnect yes connection.autoconnect-retries 0 && echo "  $c ok"
done

echo "== 3. Wi-Fi watchdog (checks router every minute, reconnects if lost)"
cat > /usr/local/bin/wifi-watchdog.sh <<'EOF'
#!/bin/bash
GW=$(ip route | awk '/^default/ {print $3; exit}')
[ -z "$GW" ] && GW=192.168.1.1
if ! ping -c 3 -W 3 "$GW" >/dev/null 2>&1; then
  logger -t wifi-watchdog "router $GW unreachable, restarting Wi-Fi"
  nmcli radio wifi off; sleep 3; nmcli radio wifi on; sleep 20
  if ! ping -c 3 -W 3 "$GW" >/dev/null 2>&1; then
    logger -t wifi-watchdog "still down, restarting NetworkManager"
    systemctl restart NetworkManager
  fi
fi
EOF
chmod +x /usr/local/bin/wifi-watchdog.sh
cat > /etc/systemd/system/wifi-watchdog.service <<'EOF'
[Unit]
Description=Reconnect Wi-Fi if router unreachable
After=NetworkManager.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/wifi-watchdog.sh
EOF
cat > /etc/systemd/system/wifi-watchdog.timer <<'EOF'
[Unit]
Description=Run Wi-Fi watchdog every minute
[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now wifi-watchdog.timer && echo ok

echo "== 4. Hardware watchdog (auto-reboot if the Pi freezes)"
mkdir -p /etc/systemd/system.conf.d
printf '[Manager]\nRuntimeWatchdogSec=15\nRebootWatchdogSec=2min\n' > /etc/systemd/system.conf.d/watchdog.conf
systemctl daemon-reexec && echo ok

echo "== 5. Persistent logs (so we can see why if it drops)"
mkdir -p /var/log/journal && systemctl restart systemd-journald && echo ok

echo "== VERIFY"
systemctl is-enabled sleep.target 2>&1
systemctl is-active wifi-watchdog.timer
systemctl show -p RuntimeWatchdogUSec
nmcli -f NAME,AUTOCONNECT,AUTOCONNECT-RETRIES con show 2>/dev/null | grep -v lo
echo DONE
