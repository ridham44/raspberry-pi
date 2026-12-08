"""Copy the room-sensor program (and the Wi-Fi details) to the FireBeetle 2 ESP32-P4 over USB, then restart it.

    1. put the Wi-Fi details in pcedge/esp32_env/wifi.secret  (2 lines: name, then password; gitignored)
    2. cabin\\.venv\\Scripts\\python.exe pcedge\\esp32_env\\flash.py COM3
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
port = sys.argv[1] if len(sys.argv) > 1 else "COM3"
mp = [sys.executable, "-m", "mpremote", "connect", port]

files = [HERE / "main.py"]
secret = HERE / "wifi.secret"
if secret.exists():
    lines = [x.strip() for x in secret.read_text(encoding="utf-8").splitlines() if x.strip()]
    if len(lines) < 2:
        sys.exit(f"{secret}: need 2 lines, the Wi-Fi name then the password")
    if lines[1] == "PUT_PASSWORD_HERE":
        sys.exit(f"{secret}: replace PUT_PASSWORD_HERE with the Wi-Fi password first")
    tmp = Path(tempfile.mkdtemp()) / "wifi.json"
    tmp.write_text(json.dumps({"ssid": lines[0], "password": lines[1]}))
    files.append(tmp)
    print(f"Wi-Fi: {lines[0]} (password from wifi.secret, not shown)")
else:
    print("no wifi.secret: the board will only report over USB")

for f in files:
    subprocess.run(mp + ["fs", "cp", str(f), f":{f.name}"], check=True, capture_output=True)
    print("copied", f.name)
if len(files) > 1:
    files[1].unlink()
subprocess.run(mp + ["reset"], check=False, capture_output=True)
print("board restarted; it now runs main.py")
