# edge: office PC app (NestJS)

Node/NestJS version of what the office PC runs in Python today (`cabin/nvr_gateway.py`, `pcedge/ai_reports.py`,
`pcedge/tunnel_keeper.py`, `pcedge/wifi_keeper.py`). It runs as one Node process:

| Part | What it does |
|---|---|
| gateway | camera snapshots from the NVR, the website's commands (AI on/off, record), and starting/stopping the AI camera processes. The AI processes are still the Python `cabin_monitor.py` + `cabin_sync.py`. |
| reports | samples the AI cameras and writes the half-hour, lunch and Conference reports |
| tunnel | cloudflared quick tunnel for the website's live video; it starts a new one when the address dies |
| wifi | moves back to the office Wi-Fi when the NVR stops answering |

It uses the same settings as the Python version: `pcedge/nvr.yaml` and the root `.env`.

```
cd edge
npm install                 # from PowerShell or cmd (Git Bash breaks sharp's install script)
npm run build
node dist/cli/cli.js        # start in the background;  ... stop  /  ... status
```

Don't run it at the same time as the Python stack, because both use port 8003. `start` refuses if the port is taken.

## Test mode (next to the live Python stack)

```
EDGE_READONLY=1 EDGE_PARTS=gateway EDGE_PORT=8103 node dist/main.js
```

Read-only: it fetches pictures and serves them on its own port. It claims no website commands, sends no heartbeat and
starts no AI. To test the tunnel too, add `EDGE_TEST_TUNNEL=1` together with `EDGE_TUNNEL_URL_FILE` and
`EDGE_TUNNEL_LOG`, both pointing at test files. The CLI also reads `EDGE_PID_FILE` and `EDGE_OUT_LOG`.
