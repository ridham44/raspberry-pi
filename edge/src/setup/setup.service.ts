// First-time setup of an office PC, from a local web page (see setup.controller.ts): sign in with the company's PC
// token, add the office Wi-Fi, add cameras. Writes the same files pcedge/setup_pc.py writes (nvr.yaml, slots/chNN/...)
// so nothing else changes. Passwords and the token are write-only: they are never sent back to the page.
// PCEDGE_DIR overrides the folder (default: pcedge/), so it can be tried on a copy.
import { Injectable } from "@nestjs/common";
import { execFile, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import sharp from "sharp";
import YAML from "yaml";
import { DigestClient } from "../gateway/digest";
import { CABIN, PC } from "../common/paths";

export class SetupError extends Error {}
const bad = (m: string): never => { throw new SetupError(m); };

export const PRESETS = ["hikvision", "dahua", "cpplus", "uniview", "generic"] as const;
export type Preset = (typeof PRESETS)[number];
export type CamInput = {
  preset?: string; name?: string; ip?: string; port?: number | string; user?: string; password?: string;
  channel?: number | string; rtsp?: string; snapshotUrl?: string; https?: boolean;
};

const TOKEN = /^npc_[0-9a-f]{48}$/;
const IP = /^(?:\d{1,3}\.){3}\d{1,3}$|^[a-z0-9]([a-z0-9.-]{0,60}[a-z0-9])?$/i;
const dir = () => process.env.PCEDGE_DIR || PC;
const nvrFile = () => path.join(dir(), "nvr.yaml");
const slotsDir = () => path.join(dir(), "slots");
const keyOf = (n: number) => `ch${String(n).padStart(2, "0")}`;

/** Read a YAML file keeping its comments and key order, change it, write it back (first original kept as .bak-setup). */
function editYaml(file: string, change: (doc: YAML.Document) => void) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  const bak = file + ".bak-setup";
  if (text && !fs.existsSync(bak)) fs.writeFileSync(bak, text, { mode: 0o600 });
  const doc = YAML.parseDocument(text || "{}\n");
  change(doc);
  fs.writeFileSync(file, String(doc), { mode: 0o600 });
}
const readNvr = (): Record<string, any> => (fs.existsSync(nvrFile()) ? (YAML.parse(fs.readFileSync(nvrFile(), "utf-8")) ?? {}) : {});

/** A server address as the PC will store it: https://host (http only for localhost), no path, no credentials. */
function cleanServer(s: unknown): string {
  let u: URL;
  try { u = new URL(String(s ?? "").trim()); } catch { return bad("Enter the server address, for example https://netraiq.example.com"); }
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) bad("The server address must start with https://");
  if (u.username || u.password) bad("The server address must not contain a user name or password.");
  return u.origin;
}

/** Plain-words reason for a failed camera / server request. */
export function plainError(e: unknown, what: string): string {
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code ?? "";
  const msg = String((e as Error)?.message ?? e);
  if (["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET"].includes(code) || /timed out|timeout|aborted/i.test(msg))
    return `Cannot reach ${what}. Check the address and port, and that this PC is on the same network.`;
  if (/Error 401|401/.test(msg)) return "The camera refused the user name or password.";
  if (/Error 404|404/.test(msg)) return "The camera answered, but there is no picture at that channel or address. Check the channel number / brand.";
  if (/not an image/i.test(msg)) return "The camera answered, but not with a picture. Check the brand and channel.";
  return `${what}: ${msg.slice(0, 120)}`;
}

@Injectable()
export class SetupService {
  // ------------------------------------------------------------------ status
  status() {
    const n = readNvr();
    return {
      signedIn: !!(n.api_url && n.pc_token), server: n.api_url ?? null,
      company: n.company_slug ? { slug: n.company_slug, name: n.company_name ?? n.company_slug } : null,
      cameras: ((n.cameras ?? []) as Record<string, any>[]).map((c) => ({
        key: c.key, name: c.name, device: c.device, preset: c.setup?.preset ?? null, ip: c.setup?.ip ?? null,
        hasPicture: !!c.snapshot, sends: (c.units ?? []).some((u: string) => u.startsWith("cabin-slot-sync@")),
      })),
      wifi: this.wifiList(),
      windows: process.platform === "win32",
    };
  }

  // ------------------------------------------------------------------ 1. sign in
  /** Ask the server who this token belongs to. */
  async hello(serverIn: unknown, tokenIn: unknown) {
    const server = cleanServer(serverIn), token = String(tokenIn ?? "").trim();
    if (!TOKEN.test(token)) bad("The PC token looks wrong. It starts with npc_ and is 52 characters long; copy it again from the Admin portal.");
    let r: Response;
    try {
      r = await fetch(`${server}/api/pc/hello`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    } catch (e) { return bad(plainError(e, "the server " + new URL(server).host)); }
    if (r.status === 401) bad("This PC token was not accepted: it is wrong, revoked, or the company is suspended. Ask for a new one in the Admin portal.");
    if (!r.ok) bad(`The server answered ${r.status}. Check the address (it should be the NetraIQ website).`);
    const j = (await r.json().catch(() => null)) as { company?: { slug: string; name: string }; pc?: string; cameras?: { id: string; name: string }[] } | null;
    if (!j?.company?.slug) bad("That address did not answer like a NetraIQ server.");
    return { server, token, company: j!.company!, pc: j!.pc ?? "", cameras: j!.cameras ?? [] };
  }

  /** Check, then write api_url + pc_token into nvr.yaml and every slot's cloud.yaml. */
  async saveLogin(serverIn: unknown, tokenIn: unknown) {
    const h = await this.hello(serverIn, tokenIn);
    const set = (doc: YAML.Document) => { doc.set("api_url", h.server); doc.set("pc_token", h.token); };
    editYaml(nvrFile(), (doc) => { set(doc); doc.set("company_slug", h.company.slug); doc.set("company_name", h.company.name); });
    let slots = 0;
    for (const d of this.slotNames()) {
      const f = path.join(slotsDir(), d, "cloud.yaml");
      if (fs.existsSync(f)) { editYaml(f, set); slots++; }
    }
    return { company: h.company, pc: h.pc, cameras: h.cameras.length, slotsUpdated: slots, restart: true };
  }

  // ------------------------------------------------------------------ 2. Wi-Fi
  wifiList(): string[] {
    try { return JSON.parse(fs.readFileSync(path.join(dir(), "wifi.json"), "utf-8")).networks ?? []; } catch { return []; }
  }

  /** Store the network in Windows (write-only password) and remember its name for the Wi-Fi keeper. */
  async wifi(ssidIn: unknown, passIn: unknown, securityIn: unknown) {
    const ssid = String(ssidIn ?? "").trim(), pass = String(passIn ?? ""), open = securityIn === "open";
    if (!ssid || ssid.length > 32 || /[\u0000-\u001f]/.test(ssid)) bad("Enter the Wi-Fi network name (1-32 characters).");
    if (!open && (pass.length < 8 || pass.length > 63)) bad("A Wi-Fi password has 8-63 characters.");
    if (process.platform !== "win32" && !process.env.SETUP_DRY_RUN) bad("Wi-Fi setup is only available on Windows PCs.");
    if (!process.env.SETUP_DRY_RUN) {
      const x = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const xml = `<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>${x(ssid)}</name>`
        + `<SSIDConfig><SSID><name>${x(ssid)}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>auto</connectionMode>`
        + `<MSM><security><authEncryption><authentication>${open ? "open" : "WPA2PSK"}</authentication><encryption>${open ? "none" : "AES"}</encryption>`
        + `<useOneX>false</useOneX></authEncryption>${open ? "" : `<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${x(pass)}</keyMaterial></sharedKey>`}`
        + `</security></MSM></WLANProfile>`;
      const tmp = path.join(os.tmpdir(), `netraiq-wifi-${crypto.randomBytes(6).toString("hex")}.xml`);
      fs.writeFileSync(tmp, xml, { mode: 0o600 });
      try {
        const out = await new Promise<string>((resolve) => execFile("netsh", ["wlan", "add", "profile", `filename=${tmp}`, "user=current"],
          { timeout: 20_000, windowsHide: true }, (err, stdout) => resolve(err ? "FAILED" : stdout)));
        if (!/added on interface/i.test(out)) bad("Windows could not add this network. Check that the PC has a Wi-Fi adapter and the name is right.");
      } finally { fs.rmSync(tmp, { force: true }); }                // the password never stays in a file
    }
    const list = [ssid, ...this.wifiList().filter((s) => s !== ssid)];
    fs.writeFileSync(path.join(dir(), "wifi.json"), JSON.stringify({ networks: list }, null, 1));
    return { networks: list, restart: true };
  }

  // ------------------------------------------------------------------ 3. cameras
  private slotNames(): string[] {
    try { return fs.readdirSync(slotsDir()).filter((d) => /^ch\d+$/.test(d)).sort(); } catch { return []; }
  }

  /** Where a brand keeps its picture and stream. The camera password is only ever substituted at the last moment. */
  private plan(c: CamInput) {
    const preset = String(c.preset ?? "") as Preset;
    if (!PRESETS.includes(preset)) bad("Choose the camera brand.");
    const ip = String(c.ip ?? "").trim();
    if (!ip || !IP.test(ip)) bad("Enter the camera's IP address, for example 192.168.1.64.");
    const ch = Number(c.channel ?? 1);
    if (!Number.isInteger(ch) || ch < 1 || ch > 99) bad("The channel number is 1 to 99 (use 1 for a single camera).");
    const user = String(c.user ?? "").trim(), password = String(c.password ?? "");
    if (!user) bad("Enter the camera's user name.");
    const port = c.port === undefined || c.port === "" ? undefined : Number(c.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) bad("The port must be a number between 1 and 65535.");
    const host = ip.includes(":") ? `[${ip}]` : ip, rport = 554;
    let snap: string | undefined, rtsp: string;
    const scheme = c.https === false ? "http" : "https";
    const p = port ? `:${port}` : "";
    switch (preset) {
      case "dahua": case "cpplus":                                  // CP Plus cameras use the Dahua protocol
        snap = `${scheme}://${host}${p}/cgi-bin/snapshot.cgi?channel=${ch}`;
        rtsp = `rtsp://${user}:{password}@${host}:${rport}/cam/realmonitor?channel=${ch}&subtype=1`; break;
      case "hikvision":
        snap = `${c.https ? "https" : "http"}://${host}${p}/ISAPI/Streaming/channels/${ch}01/picture`;
        rtsp = `rtsp://${user}:{password}@${host}:${rport}/Streaming/Channels/${ch}02`; break;
      case "uniview":
        snap = `${c.https ? "https" : "http"}://${host}${p}/images/snapshot.jpg`;
        rtsp = `rtsp://${user}:{password}@${host}:${rport}/unicast/c${ch}/s1/live`; break;
      default: {                                                    // generic: the stream address as the maker documents it
        const r = String(c.rtsp ?? "").trim();
        if (!/^rtsp:\/\/[^\s@]+$/i.test(r)) bad("Enter the camera's RTSP address, without user name and password: rtsp://192.168.1.64:554/stream1");
        rtsp = r.replace(/^rtsp:\/\//i, `rtsp://${user}:{password}@`);
        const s = String(c.snapshotUrl ?? "").trim();
        if (s) { if (!/^https?:\/\/[^\s@]+$/i.test(s)) bad("The picture address must start with http:// or https://"); snap = s; }
      }
    }
    return { preset, ip, ch, user, password, snap, rtsp };
  }

  /** One picture from the camera: the brand's snapshot address, else one frame of its video stream. */
  async testCamera(c: CamInput) {
    const p = this.plan(c);
    const what = `the camera at ${p.ip}`;
    let raw: Buffer;
    try {
      raw = p.snap ? await new DigestClient(p.user, p.password).fetch(p.snap, 10_000) : await this.frameFromRtsp(p.rtsp.replace("{password}", encodeURIComponent(p.password)));
    } catch (e) {
      if (e instanceof SetupError) throw e;
      return { ok: false as const, error: plainError(e, what) };
    }
    try {
      const img = sharp(raw), meta = await img.metadata();
      if (!meta.width) throw new Error("not an image");
      const small = await img.resize({ width: 480, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
      return { ok: true as const, bytes: raw.length, width: meta.width, height: meta.height ?? 0, jpeg: small.toString("base64") };
    } catch (e) { return { ok: false as const, error: plainError(e, what) }; }
  }

  /** One frame over RTSP with the camera AI's own Python + OpenCV (the password goes through the environment). */
  private frameFromRtsp(url: string): Promise<Buffer> {
    const py = String(readNvr().python || path.join(CABIN, ".venv", "Scripts", "python.exe"));
    const code = "import os,sys,cv2\nc=cv2.VideoCapture(os.environ['RTSP_URL'])\nok,f=c.read()\nif not ok: sys.exit(3)\nsys.stdout.buffer.write(cv2.imencode('.jpg',f)[1].tobytes())";
    return new Promise((resolve, reject) => {
      const p = spawn(fs.existsSync(py) ? py : "python", ["-I", "-c", code], { env: { ...process.env, RTSP_URL: url }, windowsHide: true });
      const out: Buffer[] = [];
      const t = setTimeout(() => { p.kill(); reject(new Error("timed out")); }, 20_000);
      p.stdout.on("data", (d: Buffer) => out.push(d));
      p.on("error", () => { clearTimeout(t); reject(new Error("Python with OpenCV was not found on this PC.")); });
      p.on("close", (code2) => { clearTimeout(t); code2 === 0 ? resolve(Buffer.concat(out)) : reject(new Error("timed out: no picture from the video stream")); });
    });
  }

  /** Create slots/chNN and the nvr.yaml entry for a camera that passed the test. */
  async addCamera(c: CamInput) {
    const t = await this.testCamera(c);
    if (!t.ok) bad(`The camera did not give a picture, so it was not saved. ${t.error}`);
    const p = this.plan(c);
    const nvr = readNvr();
    if (!nvr.api_url || !nvr.pc_token) bad("Sign in with the PC token first (step 1).");
    const cams: Record<string, any>[] = nvr.cameras ?? [];
    const used = new Set(cams.map((x) => String(x.key)));
    let n = p.ch;
    while (used.has(keyOf(n))) n++;                                 // the channel is taken (another camera): next free number
    if (n > 99) bad("No free camera number left.");
    const key = keyOf(n), port = 8010 + n;
    const name = String(c.name ?? "").trim().slice(0, 60) || `Camera ${n}`;
    const slug = String(nvr.company_slug ?? "");
    const device = slug && slug !== "work24" ? `${slug}-${key}` : `nvr-${key}`;
    if (cams.some((x) => x.device === device || x.port === port)) bad("This camera id or port is already used.");

    const slot = path.join(slotsDir(), key);
    fs.mkdirSync(slot, { recursive: true });
    const tmplName = this.slotNames().find((d) => fs.existsSync(path.join(slotsDir(), d, "cabin.yaml")));
    const base = YAML.parse(fs.readFileSync(tmplName ? path.join(slotsDir(), tmplName, "cabin.yaml") : path.join(CABIN, "cabin.yaml"), "utf-8"));
    base.camera = { ...base.camera, source: "rtsp", rtsp_url: p.rtsp, width: 704, height: 576, rotate: 0 };
    delete base.camera.stream_url;
    base.server = { ...(base.server ?? {}), port };
    base.camera_name = name;
    for (const [k, v] of [["table_monitor", { enabled: false, eating_check: false }], ["inventory", { enabled: false }]] as const)
      base[k] = { ...(base[k] ?? {}), ...v };                       // lunch-room extras are off for a new camera, as in setup_pc.py
    fs.writeFileSync(path.join(slot, "cabin.yaml"), `# AI slot for ${name} (${p.preset}). Written by the setup page.\n` + YAML.stringify(base), { mode: 0o600 });
    fs.writeFileSync(path.join(slot, "camera.secret"), p.password, { mode: 0o600 });
    fs.writeFileSync(path.join(slot, "cloud.yaml"), YAML.stringify({
      api_url: nvr.api_url, pc_token: nvr.pc_token, device_id: device, device_name: name,
      cabin_url: `http://localhost:${port}/api/cabin`, heartbeat_seconds: 20,
    }), { mode: 0o600 });
    for (const f of ["tracker.yaml", "tracker_objects.yaml", "dashboard.html"])
      if (fs.existsSync(path.join(CABIN, f))) fs.copyFileSync(path.join(CABIN, f), path.join(slot, f));
    if (!fs.existsSync(path.join(slot, "models")) && process.platform === "win32" && !process.env.SETUP_DRY_RUN) {
      await new Promise<void>((resolve) => execFile("cmd", ["/c", "mklink", "/J", path.join(slot, "models"), path.join(CABIN, "models")], { windowsHide: true }, () => resolve()));
    } else if (!fs.existsSync(path.join(slot, "models")) && process.platform !== "win32") {
      fs.symlinkSync(path.join(CABIN, "models"), path.join(slot, "models"));
    }
    const entry: Record<string, any> = {
      key, name, device, port, units: [`cabin-slot@${key}`, `cabin-slot-sync@${key}`],
      setup: { preset: p.preset, ip: p.ip, channel: p.ch },
    };
    if (p.snap) entry.snapshot = { url: p.snap, user: p.user, password: p.password };
    editYaml(nvrFile(), (doc) => {
      const seq = (doc.get("cameras") as YAML.YAMLSeq | undefined) ?? new YAML.YAMLSeq();
      seq.add(doc.createNode(entry));
      doc.set("cameras", seq);
    });
    return { key, name, device, port, restart: true };
  }

  /** Take a camera out. Its folder is moved to slots/_removed (data kept), not deleted. */
  removeCamera(keyIn: unknown) {
    const key = String(keyIn ?? "");
    if (!/^ch\d{2}$/.test(key)) bad("Unknown camera.");
    const nvr = readNvr();
    if (!(nvr.cameras ?? []).some((x: Record<string, any>) => x.key === key)) bad("Unknown camera.");
    editYaml(nvrFile(), (doc) => {
      const seq = doc.get("cameras") as YAML.YAMLSeq;
      const i = seq.items.findIndex((it) => (it as YAML.YAMLMap).get("key") === key);
      if (i >= 0) seq.items.splice(i, 1);
    });
    const slot = path.join(slotsDir(), key);
    if (fs.existsSync(slot)) {
      const gone = path.join(slotsDir(), "_removed");
      fs.mkdirSync(gone, { recursive: true });
      fs.renameSync(slot, path.join(gone, `${key}-${Date.now()}`));
    }
    return { removed: key, restart: true };
  }
}
