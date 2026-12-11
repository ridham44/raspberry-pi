// run / run stop / run status for the Node edge app (root run.cmd calls this).
//   node edge/dist/cli/cli.js            start everything in the background (gateway + AI cameras, reports, tunnel, Wi-Fi)
//   node edge/dist/cli/cli.js stop       stop everything (the edge process and all it started)
//   node edge/dist/cli/cli.js status     what runs, which cameras send pictures, which have AI
//   node edge/dist/cli/cli.js report     one AI report of the last hour now (was ai_reports.py --now)
// Nothing starts by itself (user, 10 Dec: "nothing start until i say"). Starting twice is refused.
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { sleep } from "../common/log";
import { PC, nvrCfg } from "../common/paths";
import { fmt, now } from "../common/time";

const MAIN = path.join(__dirname, "..", "main.js");
const PID_FILE = process.env.EDGE_PID_FILE || path.join(PC, "edge.pid");
const OUT = process.env.EDGE_OUT_LOG || path.join(PC, "edge.out.log");
type Pid = { pid: number; port: number; started: string };

const defaultPort = () => Number(process.env.EDGE_PORT || nvrCfg().port || 8003);

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((r) => execFile(cmd, args, { windowsHide: true }, (_e, out) => r(String(out || ""))));
}

/** Our edge process, if the pid file names a node.exe that is still alive. */
async function edgeProc(): Promise<Pid | null> {
  let p: Pid;
  try { p = JSON.parse(fs.readFileSync(PID_FILE, "utf8")); } catch { return null; }
  const out = await run("tasklist", ["/FI", `PID eq ${p.pid}`, "/FO", "CSV", "/NH"]);
  return /^"node\.exe"/im.test(out) ? p : null;      // gone, or the number now belongs to another program
}

async function answers(port: number): Promise<boolean> {
  try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(8000) }); return true; }
  catch { return false; }
}

async function status() {
  const p = await edgeProc();
  const port = p?.port ?? defaultPort();
  if (!p) {
    console.log((await answers(port))
      ? `Edge (Node) is stopped, but something else answers on port ${port} (the Python stack?  run stop  there first).`
      : "Stopped. Start with:  run");
    return;
  }
  console.log(`Running: edge pid ${p.pid}, port ${port}, since ${p.started}`);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/cams`, { signal: AbortSignal.timeout(20_000) });
    const d: any = await r.json();
    const live = d.cams.filter((c: any) => c.snap_age != null && c.snap_age < 30);
    console.log(`Cameras sending pictures: ${live.length} of ${d.cams.length}`);
    console.log("AI on:", d.cams.filter((c: any) => c.ai).map((c: any) => `${c.key} ${c.name}`).join(", ") || "none yet (starts within ~2 min)");
    console.log(`Free memory: ${d.mem_free_mb} MB`);
  } catch (e) {
    console.log("Gateway not answering yet (it takes 1-2 min to start):", (e as Error).message);
  }
  const urlFile = process.env.EDGE_TUNNEL_URL_FILE || path.join(PC, "tunnel-url.txt");
  try { console.log("Website live address:", fs.readFileSync(urlFile, "utf8").trim()); } catch { /* no tunnel yet */ }
}

async function start() {
  if (await edgeProc()) { console.log("Already running - not starting a second copy.\n"); return status(); }
  const port = defaultPort();
  if (await answers(port)) {
    console.log(`Port ${port} is already in use (the Python stack?). Stop that first, then start again.`);
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(MAIN)) { console.log(`Not built: ${MAIN} missing (cd edge && npm run build).`); process.exitCode = 1; return; }
  try { if (fs.statSync(OUT).size > 5_000_000) fs.renameSync(OUT, OUT.replace(/\.log$/, ".prev.log")); } catch { /* new log */ }
  const out = fs.openSync(OUT, "a");
  // detached + hidden: keeps running after this terminal closes, no window
  const child = spawn(process.execPath, [MAIN], { detached: true, windowsHide: true, stdio: ["ignore", out, out], cwd: PC, env: process.env });
  fs.closeSync(out);
  const started = fmt(now(), "%Y-%m-%d %H:%M:%S") + " IST";
  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: child.pid!, port, started } satisfies Pid));
  child.unref();
  console.log("Starting (cameras need 1-2 min, AI 2-4 min on this PC)...");
  for (let i = 0; i < 36; i++) {                       // wait up to 3 min for the gateway
    await sleep(5000);
    if (child.exitCode !== null || !(await edgeProc())) {
      console.log(`Edge stopped right away - see ${OUT}`);
      fs.rmSync(PID_FILE, { force: true });
      process.exitCode = 1;
      return;
    }
    if (await answers(port)) break;
  }
  await status();
}

async function stop() {
  const p = await edgeProc();
  if (!p) { fs.rmSync(PID_FILE, { force: true }); console.log("Already stopped."); return; }
  // the whole tree: edge + its AI camera processes + cloudflared
  console.log((await run("taskkill", ["/PID", String(p.pid), "/T", "/F"])).trim().split(/\r?\n/).length, "processes stopped.");
  fs.rmSync(PID_FILE, { force: true });
}

async function report() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  await require("../reports/reports.service").ReportsService.runNow();
}

const cmd = (process.argv[2] || "start").toLowerCase();
const fn = ({ start, stop, status, report } as Record<string, () => Promise<void>>)[cmd];
if (fn) void fn().catch((e) => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
else console.log("usage: run | run stop | run status | run report");
