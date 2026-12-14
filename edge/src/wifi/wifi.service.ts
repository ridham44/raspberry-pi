// Keep the office PC on the Wi-Fi that reaches the cameras' NVR (port of pcedge/wifi_keeper.py).
// On 9 Dec 2026 at 13:21 Windows moved the laptop by itself to another router (stronger signal): the NVR was
// unreachable and the lunch AI saw nothing for 40 minutes. This watches the NVR every 20 s; when it has not answered
// for about a minute and an office network is in range, it reconnects to the first office network that works (in
// OFFICE order). If none works it goes back to the network it was on, so the PC never ends up offline.
import { Injectable } from "@nestjs/common";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileLog, sleep } from "../common/log";
import { PC } from "../common/paths";

const OFFICE_DEFAULT = ["Raidlayer 3 ACT 500_5G", "Raidlayer 3 ACT 500", "Raidlayer 3 ACT 500_EXT"];   // best first (measured 9 Dec)
/** Office networks, best first: the list saved by the setup page (pcedge/wifi.json) or the built-in default. */
function officeNetworks(): string[] {
  try {
    const l = JSON.parse(fs.readFileSync(path.join(process.env.PCEDGE_DIR || PC, "wifi.json"), "utf-8")).networks;
    if (Array.isArray(l) && l.length && l.every((x) => typeof x === "string")) return l;
  } catch { /* none saved */ }
  return OFFICE_DEFAULT;
}
const OFFICE = officeNetworks();
const CHECK_S = 20, FAILS_BEFORE_FIX = 3, RETRY_S = 180;
const log = fileLog("wifi", path.join(PC, "wifi_keeper.log"));

function run(cmd: string, args: string[], timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve) => execFile(cmd, args, { timeout: timeoutMs, windowsHide: true },
    (err, stdout) => resolve(stdout || String(err ?? ""))));
}

/** The NVR address from the camera configs (rtsp://user@HOST:554/...). */
function nvrHost(): string {
  const slots = path.join(PC, "slots");
  try {
    for (const d of fs.readdirSync(slots).filter((n) => n.startsWith("ch")).sort()) {
      const f = path.join(slots, d, "cabin.yaml");
      if (!fs.existsSync(f)) continue;
      const m = fs.readFileSync(f, "utf-8").match(/rtsp:\/\/[^@\s]*@([\d.]+)/);
      if (m) return m[1];
    }
  } catch { /* default below */ }
  return "192.168.0.200";
}

const reachable = async (host: string) => (await run("ping", ["-n", "1", "-w", "1500", host], 5000)).includes("TTL=");

async function ssid(): Promise<string | null> {
  const m = (await run("netsh", ["wlan", "show", "interfaces"])).match(/^\s+SSID\s+:\s*(.+)$/m);
  return m ? m[1].trim() : null;
}

async function connect(name: string, host: string, waitS = 25): Promise<boolean> {
  const out = await run("netsh", ["wlan", "connect", `name=${name}`, "interface=Wi-Fi"]);
  if (!out.includes("successfully")) return false;             // e.g. "not available to connect" (out of range)
  for (let i = 0; i < waitS; i++) {
    await sleep(1000);
    if ((await ssid()) === name && (await reachable(host))) return true;
  }
  return false;
}

@Injectable()
export class WifiService {
  start() {
    void this.loop();
  }

  private async loop() {
    const host = nvrHost();
    log.info(`watching NVR ${host}; office networks: ${JSON.stringify(OFFICE)}`);
    let fails = 0, lastFix = 0;
    for (;;) {
      if (await reachable(host)) {
        if (fails >= FAILS_BEFORE_FIX) log.info(`NVR answers again (on ${await ssid()})`);
        fails = 0;
      } else {
        fails++;
        if (fails >= FAILS_BEFORE_FIX && Date.now() / 1000 - lastFix >= RETRY_S) {
          lastFix = Date.now() / 1000;
          const was = await ssid();
          const router = host.split(".").slice(0, 3).join(".") + ".1";
          if (was && OFFICE.includes(was) && (await reachable(router))) {
            log.warn(`NVR ${host} not answering but the office router does (Wi-Fi fine): NVR/camera problem`);
            await sleep(CHECK_S * 1000);
            continue;
          }
          log.warn(`NVR not answering for ~${fails * CHECK_S} s (Wi-Fi: ${was}): trying the office networks`);
          let done: string | null = null;
          for (const n of OFFICE) if (await connect(n, host)) { done = n; break; }
          if (done) { log.info(`reconnected to ${done}, NVR answers`); fails = 0; }
          else if (was && (await ssid()) !== was) { await connect(was, "1.1.1.1"); log.warn(`no office network reachable, back on ${await ssid()}`); }
          else log.warn(`no office network reachable (staying on ${was})`);
        }
      }
      await sleep(CHECK_S * 1000);
    }
  }
}
