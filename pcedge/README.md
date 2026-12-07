# pcedge: run the Pi's job on this PC

The PC runs the NVR gateway, an AI process for each camera and Supabase sync, all under the same device ids as the Pi.
The website (people-counter-swart.vercel.app) needs no changes.

## Before you start
1. **Connect the laptop to the camera network** (cable or that Wi-Fi). The NVR is at 192.168.0.200.
2. **Switch the Pi off.** The PC uses the Pi's device ids, so both can't run at once.
3. All keys live in the project's `.env` (gitignored, one folder up). The names `setup_pc.py` reads:
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`
   - `NVR_PASSWORD`: the NVR admin password.
   - `DEVICE_KEY_GATEWAY`: the device key of `work24rspi-nvr`.
   - `DEVICE_KEY_CH01` … `DEVICE_KEY_CH11`: the device keys of `nvr-ch01` … `nvr-ch11`.
   - Optional: `PC_MAX_AI` (default 2), `PC_MIN_FREE_MB` (default 400).

   Device keys can be read in the Supabase SQL editor with `select id, device_key from devices;`.

## Run
    cabin\.venv\Scripts\python.exe pcedge\setup_pc.py
    powershell -ExecutionPolicy Bypass -File pcedge\start.ps1

- `start.ps1` downloads cloudflared on the first run.
- It starts a tunnel and the gateway. After that, the AI switches on the website's Cameras page start and stop camera AI on this PC.
- Press Ctrl+C to stop everything.

## Limits on this laptop
- Memory: one AI camera needs about 500 to 650 MB, and this laptop usually has under 1 GB free.
  - `max_ai` is 2.
  - The gateway refuses to start AI when free memory drops below `min_free_mb`.
- Speed: OpenVINO gives about 2.6 fps for one camera, and less when two cameras share the CPU.
- Face, gesture, activity, gender and clothing are switched off to save memory.
- The PC must stay awake. Set sleep to "never" while it's plugged in.
