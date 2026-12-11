// NetraIQ NVR gateway (port of cabin/nvr_gateway.py): every office CCTV camera for the website, and which cameras
// get AI.
//   * Snapshots: one still per camera every few seconds (NVR HTTPS snapshot.cgi, digest login). No video decoding.
//   * AI selection: the website queues an 'ai_select' command (Supabase commands table, device = this gateway);
//     this service claims it and starts / stops the per-camera AI processes (max `max_ai`, memory permitting).
//   * Heartbeat with the tunnel URL -> devices.video_url, so the website can reach this PC.
// Test mode (EDGE_READONLY=1): snapshots and the web server only, no commands, heartbeat or AI processes, so it can
// run next to the live gateway on another port.
import { Injectable, OnApplicationShutdown } from "@nestjs/common";
import { ChildProcess, execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import sharp from "sharp";
import { errText, fileLog, sleep } from "../common/log";
import { CABIN, CamCfg, NvrCfg, PC, nvrCfg } from "../common/paths";
import { rpc } from "../common/supabase";
import { DigestClient } from "./digest";

const log = fileLog("nvr-gateway", path.join(PC, "edge.log"));
export const READONLY = process.env.EDGE_READONLY === "1";

type Snap = { jpg: Buffer | null; t: number; err: string | null };

@Injectable()
export class GatewayService implements OnApplicationShutdown {
  readonly cfg: NvrCfg = nvrCfg();
  readonly cams: CamCfg[] = this.cfg.cameras;
  readonly byKey = new Map(this.cams.map((c) => [c.key, c]));
  readonly maxAi = Number(this.cfg.max_ai ?? 4);
  readonly snaps = new Map<string, Snap>(this.cams.map((c) => [c.key, { jpg: null, t: 0, err: null }]));
  private readonly clients = new Map<string, DigestClient>();
  private readonly procs = new Map<string, ChildProcess>();          // unit name -> process (process mode)
  private readonly selFile = this.cfg.selection_file || path.join(CABIN, "ai_selection.json");
  private readonly slotsDir = this.cfg.slots_dir || path.join(path.dirname(CABIN), "slots");
  private readonly py = this.cfg.python || path.join(CABIN, ".venv", "Scripts", "python.exe");
  private applying: Promise<unknown> = Promise.resolve();
  private stopping = false;

  start() {
    if (!READONLY && fs.existsSync(this.selFile)) {                   // restore the last AI choice after a reboot
      try {
        const cams = JSON.parse(fs.readFileSync(this.selFile, "utf-8")).cams as string[];
        void this.applySelection(cams);
      } catch (e) { log.warn(`could not restore selection: ${errText(e)}`); }
    }
    const n = Number(this.cfg.snapshot_workers ?? 3);
    for (let i = 0; i < n; i++) void this.snapshotLoop(i, n);
    if (!READONLY) { void this.commandLoop(); void this.restartCrashed(); }
    log.info(`NVR gateway: ${this.cams.length} cameras, AI max ${this.maxAi}, units: process${READONLY ? " (TEST MODE: read-only)" : ""}`);
  }

  // ------------------------------------------------------------------ snapshots
  private async grab(cam: CamCfg) {
    const s = cam.snapshot;
    if (!s) return;
    let c = this.clients.get(cam.key);
    if (!c) { c = new DigestClient(s.user, s.password); this.clients.set(cam.key, c); }
    const snap = this.snaps.get(cam.key)!;
    try {
      const data = await c.fetch(s.url, 8000);
      const w = Number(this.cfg.snapshot_width ?? 640);
      const img = sharp(data);
      const meta = await img.metadata();
      if (!meta.width) throw new Error("not an image");
      const jpg = await (meta.width > w ? img.resize({ width: w, kernel: "lanczos3" }) : img).jpeg({ quality: 72 }).toBuffer();
      Object.assign(snap, { jpg, t: Date.now() / 1000, err: null });
    } catch (e) {                                                      // keep the last good picture, report the error
      snap.err = errText(e, 120);
    }
  }

  private async snapshotLoop(worker: number, n: number) {
    const mine = this.cams.filter((c, i) => i % n === worker && c.snapshot);
    const every = Number(process.env.EDGE_SNAP_EVERY || this.cfg.snapshot_every_s || 5) * 1000;   // test mode: slower, spares the Wi-Fi
    while (!this.stopping) {
      const t0 = Date.now();
      for (const c of mine) await this.grab(c);
      await sleep(Math.max(500, every - (Date.now() - t0)));
    }
  }

  // ------------------------------------------------------------------ AI processes ("process" mode, as on Windows)
  // Each camera's AI = units like cabin-slot@ch08 (camera monitor) and cabin-slot-sync@ch08 (cloud sync), run from
  // the slot folder <slots_dir>/<key> (cabin.yaml, cloud.yaml, camera.secret).
  private unitCmd(u: string) {
    const [kind, key] = u.split("@");
    const slot = path.join(this.slotsDir, key);
    const script = ({ "cabin-slot": "cabin_monitor.py", "cabin-slot-sync": "cabin_sync.py" } as Record<string, string>)[kind];
    if (!script || !fs.existsSync(slot)) return null;
    return {
      cmd: this.py, args: [path.join(CABIN, script)], cwd: slot,
      env: { ...process.env, PYTHONUNBUFFERED: "1", CABIN_HOME: slot, CLOUD_CFG: path.join(slot, "cloud.yaml") },
      logFile: path.join(slot, kind === "cabin-slot" ? "run.log" : "sync.log"),
    };
  }

  unitActive(u: string) {
    const p = this.procs.get(u);
    return !!p && p.exitCode === null && p.signalCode === null;
  }

  private unitStart(u: string) {
    if (READONLY || this.unitActive(u)) return;
    const spec = this.unitCmd(u);
    if (!spec) { log.warn(`cannot start ${u}: no slot folder ${path.join(this.slotsDir, u.split("@")[1] ?? "")}`); return; }
    const out = fs.openSync(spec.logFile, "a");
    const p = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ["ignore", out, out], windowsHide: true });
    fs.closeSync(out);
    p.on("error", (e) => log.warn(`${u}: ${errText(e)}`));
    this.procs.set(u, p);
    log.info(`started ${u} (pid ${p.pid})`);
  }

  /** Stop a unit and everything it started (venv python.exe is a launcher with a child). */
  private async unitStop(u: string) {
    const p = this.procs.get(u);
    this.procs.delete(u);
    if (!p || p.exitCode !== null || p.signalCode !== null || !p.pid) return;
    const exited = new Promise<void>((r) => p.once("exit", () => r()));
    await new Promise<void>((r) => execFile("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true }, () => r()));
    await Promise.race([exited, sleep(10_000)]);
    log.info(`stopped ${u}`);
  }

  private async restartCrashed() {                                    // like systemd Restart=on-failure
    while (!this.stopping) {
      await sleep(10_000);
      for (const [u, p] of [...this.procs]) {
        if (p.exitCode !== null && p.exitCode !== 0) {
          log.warn(`${u} exited with code ${p.exitCode}, restarting`);
          this.procs.delete(u);
          this.unitStart(u);
        }
      }
    }
  }

  aiState(): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const c of this.cams) if (c.units?.length) out[c.key] = this.unitActive(c.units[0]);
    return out;
  }

  /** Start AI on exactly these cameras (max max_ai, in order), stopping the others first. One at a time. */
  applySelection(keys: string[]) {
    const run = async () => {
      keys = [...new Set(keys)].filter((k) => this.byKey.get(k)?.units?.length).slice(0, this.maxAi);
      for (const c of this.cams)                                       // stop first, frees memory for the new ones
        if (c.units?.length && !keys.includes(c.key)) for (const u of [...c.units].reverse()) await this.unitStop(u);
      const started: string[] = [], skipped: string[] = [];
      for (const k of keys) {
        const c = this.byKey.get(k)!;
        if (this.unitActive(c.units![0])) { started.push(k); continue; }
        if (memAvailableMb() < Number(this.cfg.min_free_mb ?? 700)) { skipped.push(k); log.warn(`not starting AI on ${k}: low memory`); continue; }
        for (const u of c.units!) this.unitStart(u);
        started.push(k);
        await sleep(8000);                                             // let it load its models before the next one
      }
      fs.writeFileSync(this.selFile, JSON.stringify({ cams: started, at: Date.now() / 1000 }));
      log.info(`AI selection applied: ${JSON.stringify(started)} (skipped: ${JSON.stringify(skipped)})`);
      return { cams: started, skipped };
    };
    const p = this.applying.then(run, run);
    this.applying = p.catch(() => undefined);
    return p;
  }

  // ------------------------------------------------------------------ website commands + heartbeat
  private async commandLoop() {
    let lastHb = 0;
    while (!this.stopping) {
      try {
        const cmd = await rpc(this.cfg, "claim_command");
        if (cmd && cmd.kind === "ai_select") {
          const cams: string[] = cmd.params?.cams ?? [];
          log.info(`command ${cmd.id}: AI on ${JSON.stringify(cams)}`);
          const res = await this.applySelection(cams);
          await rpc(this.cfg, "finish_command", { p_id: cmd.id, p_status: "done", p_result: res });
        } else if (cmd) {
          await rpc(this.cfg, "finish_command", { p_id: cmd.id, p_status: "failed", p_result: { error: "unknown command" } });
        }
        if (Date.now() / 1000 - lastHb > 20) {
          // source tells the website which machine runs the AI: "nvr-gateway" = Pi, "nvr-gateway-pc" = PC
          const hb: Record<string, unknown> = { type: "heartbeat", source: "nvr-gateway-pc", fps: null, cpu_temp: null, error: null };
          try {
            const u = fs.readFileSync(this.cfg.video_url_file || path.join(PC, "tunnel-url.txt"), "utf-8").trim();
            if (u) hb.video_url = u;
          } catch { /* no tunnel yet */ }
          await rpc(this.cfg, "ingest", { p: hb });
          lastHb = Date.now() / 1000;
        }
      } catch (e) {
        log.warn(`cloud: ${errText(e)}`);
      }
      await sleep(4000);
    }
  }

  async onApplicationShutdown() {
    this.stopping = true;
    for (const u of [...this.procs.keys()]) await this.unitStop(u);
  }
}

/** Available physical memory in MB (same meaning as psutil.virtual_memory().available on Windows). */
export function memAvailableMb() {
  return Math.floor(os.freemem() / 2 ** 20);
}
