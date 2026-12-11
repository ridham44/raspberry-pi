// Keeps the website's live-video link working (was pcedge/tunnel_keeper.py): runs a cloudflared quick tunnel to
// the gateway, writes its https address to pcedge/tunnel-url.txt (the gateway heartbeat sends it to the website),
// and starts a fresh tunnel when the public address stops answering.
// Why: after an internet drop Cloudflare can delete a quick tunnel ("Tunnel not found") while cloudflared keeps
// retrying the dead one forever, so the website shows no video until someone restarts it.
import { Injectable, OnApplicationShutdown } from "@nestjs/common";
import { ChildProcess, execFile, spawn } from "node:child_process";
import * as dns from "node:dns/promises";
import * as fs from "node:fs";
import * as path from "node:path";
import * as tls from "node:tls";
import { errText, fileLog, sleep } from "../common/log";
import { PC } from "../common/paths";

const CF = path.join(PC, "bin", "cloudflared.exe");
// test mode uses its own files so the live link is never touched
const URL_FILE = process.env.EDGE_TUNNEL_URL_FILE || path.join(PC, "tunnel-url.txt");
const LOG = process.env.EDGE_TUNNEL_LOG || path.join(PC, "tunnel.log");
const CHECK_S = 60;        // test the public address this often
const FAILS = 3;           // this many failed tests in a row = start a new tunnel
const CF_EDGE = ["104.16.230.132", "104.16.231.132"];   // Cloudflare edge for *.trycloudflare.com (fallback list)
const log = fileLog("tunnel", process.env.EDGE_TUNNEL_LOG ? process.env.EDGE_TUNNEL_LOG + ".keeper.log" : path.join(PC, "tunnel_keeper.log"));

@Injectable()
export class TunnelService implements OnApplicationShutdown {
  private p: ChildProcess | null = null;
  private stopping = false;
  constructor() {}

  start(port: number) {
    void this.loop(port);
  }

  /** First run on a new PC: fetch cloudflared (what start.ps1 used to do). */
  private async ensureCloudflared() {
    if (fs.existsSync(CF)) return;
    log.info("downloading cloudflared...");
    const r = await fetch("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe");
    if (!r.ok) throw new Error(`cloudflared download: HTTP ${r.status}`);
    fs.mkdirSync(path.dirname(CF), { recursive: true });
    fs.writeFileSync(CF + ".part", Buffer.from(await r.arrayBuffer()));
    fs.renameSync(CF + ".part", CF);
  }

  /** Start cloudflared and wait (up to 2 minutes) for its trycloudflare address. */
  private async startTunnel(port: number): Promise<string | null> {
    fs.rmSync(URL_FILE, { force: true });
    const begin = fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;          // only this run's output counts
    const out = fs.openSync(LOG, "a");
    const p = spawn(CF, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", out, out], windowsHide: true });
    fs.closeSync(out);
    p.on("error", (e) => log.warn(`cloudflared: ${errText(e)}`));
    this.p = p;
    for (let i = 0; i < 120; i++) {
      await sleep(1000);
      if (p.exitCode !== null) break;
      const fd = fs.openSync(LOG, "r");
      const size = fs.fstatSync(fd).size, buf = Buffer.alloc(Math.max(0, size - begin));
      fs.readSync(fd, buf, 0, buf.length, begin);
      fs.closeSync(fd);
      const m = buf.toString("latin1").match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/g);  // not the API in error lines
      if (m) {
        const url = m[m.length - 1];
        fs.writeFileSync(URL_FILE, url, "ascii");
        log.info(`tunnel up: ${url}`);
        return url;
      }
    }
    log.warn("cloudflared gave no address, retrying");
    await this.stopTunnel();
    return null;
  }

  private async stopTunnel() {
    const p = this.p;
    this.p = null;
    if (!p || p.exitCode !== null || !p.pid) return;
    const exited = new Promise<void>((r) => p.once("exit", () => r()));
    await new Promise<void>((r) => execFile("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true }, () => r()));
    await Promise.race([exited, sleep(10_000)]);
  }

  /** Is the public address answering? Tried through normal DNS, then straight at Cloudflare's edge: the office
   *  router's DNS can take minutes to learn a new quick-tunnel name, which must not count as a dead tunnel. */
  private async works(url: string): Promise<boolean> {
    try {
      const r = await fetch(url + "/api/cams", { signal: AbortSignal.timeout(15_000) });
      if (r.status === 200) return true;
    } catch { /* try the edge directly */ }
    const host = url.split("//")[1];
    let ips: string[];
    try { ips = [...new Set(await dns.resolve4("api.trycloudflare.com"))].sort(); } catch { ips = []; }
    if (!ips.length) ips = CF_EDGE;
    for (const ip of ips) {
      const ok = await new Promise<boolean>((resolve) => {
        const s = tls.connect({ host: ip, port: 443, servername: host, timeout: 15_000 }, () => {
          s.write(`GET /api/cams HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
        });
        s.once("data", (d: Buffer) => { resolve(d.toString("latin1").split(" ")[1] === "200"); s.destroy(); });
        s.on("timeout", () => { s.destroy(); resolve(false); });
        s.on("error", () => resolve(false));
      });
      if (ok) return true;
    }
    return false;
  }

  private async loop(port: number) {
    let url: string | null = null, fails = 0;
    while (!this.stopping) {
      try {
        if (!this.p || this.p.exitCode !== null) {
          await this.ensureCloudflared();
          url = await this.startTunnel(port);
          fails = 0;
          if (!url) { await sleep(30_000); continue; }
          await sleep(20_000);                     // new quick-tunnel DNS needs a few seconds to resolve
        }
        fails = (await this.works(url!)) ? 0 : fails + 1;
        if (fails) log.warn(`public address not answering (${fails}/${FAILS})`);
        if (fails >= FAILS) {
          log.warn("starting a new tunnel");
          await this.stopTunnel();
          continue;
        }
      } catch (e) {
        log.warn(`tunnel keeper: ${errText(e)}`);
      }
      await sleep(CHECK_S * 1000);
    }
  }

  async onApplicationShutdown() {
    this.stopping = true;
    await this.stopTunnel();
  }
}
