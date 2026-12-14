// Supabase over plain HTTP (same calls as the Python services): Storage with the service key (AI reports bucket)
// and the device RPCs (claim_command / finish_command / ingest) with a device key.
import { ENV, nvrCfg } from "./paths";

export const BUCKET = "ai-reports";

export class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

/** api_url + pc_token from pcedge/nvr.yaml (re-read at most once a minute): when set, files go through the website's
 *  API into this company's own folder and this PC needs no storage key. */
let tokenCfg: { at: number; api: string; token: string } | null = null;
function viaApi(): { api: string; token: string } | null {
  if (!tokenCfg || Date.now() - tokenCfg.at > 60_000) {
    let api = "", token = "";
    try { const c = nvrCfg() as { api_url?: string; pc_token?: string }; api = (c.api_url ?? "").replace(/\/$/, ""); token = c.pc_token ?? ""; } catch { /* no config */ }
    tokenCfg = { at: Date.now(), api, token };
  }
  return tokenCfg.api && tokenCfg.token ? tokenCfg : null;
}

/** The same storage calls as below, through POST {api_url}/api/pc/storage. */
async function sbApi(a: { api: string; token: string }, method: string, p: string, body?: unknown, ctype = "application/json") {
  let req: Record<string, unknown>;
  const list = /^object\/list\//.test(p);
  const name = p.startsWith(`object/${BUCKET}/`) ? p.slice(`object/${BUCKET}/`.length) : "";
  if (list) req = { op: "list", prefix: (body as { prefix?: string })?.prefix ?? "" };
  else if (method === "DELETE") req = { op: "delete", names: (body as { prefixes?: string[] })?.prefixes ?? [] };
  else if (method === "POST" && name) req = { op: "put", name, ctype, data: (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))).toString("base64") };
  else if (method === "GET" && name) req = { op: "get", name };
  else throw new HttpError(400, `unsupported storage call ${method} ${p}`);
  const r = await fetch(`${a.api}/api/pc/storage`, {
    method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" }, body: JSON.stringify(req),
  });
  const txt = await r.text();
  if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status} ${txt.slice(0, 200)}`);
  const j = txt ? JSON.parse(txt) : {};
  if (req.op === "get") return Buffer.from(j.data ?? "", "base64");
  if (req.op === "list") return Buffer.from(JSON.stringify(j.files ?? []));
  return Buffer.alloc(0);
}

async function sb(method: string, p: string, body?: unknown, ctype = "application/json", extra: Record<string, string> = {}) {
  const a = viaApi();
  if (a) return sbApi(a, method, p, body, ctype);
  const key = ENV.SUPABASE_SERVICE_ROLE_KEY;
  const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const r = await fetch(ENV.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/" + p, {
    method, body: data, signal: AbortSignal.timeout(30_000),
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": ctype, ...extra },
  });
  const buf = Buffer.from(await r.arrayBuffer());
  if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status} ${buf.toString("utf-8").slice(0, 200)}`);
  return buf;
}

export async function putJson(name: string, obj: unknown) {
  await sb("POST", `object/${BUCKET}/${name}`, Buffer.from(JSON.stringify(obj), "utf-8"), "application/json",
    { "x-upsert": "true", "Cache-Control": "no-cache" });
}

export async function getJson<T = any>(name: string, fallback: T | null = null): Promise<T | null> {
  try {
    return JSON.parse((await sb("GET", `object/${BUCKET}/${name}`)).toString("utf-8")) as T;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return fallback;
    throw e;
  }
}

export async function listPrefix(prefix: string): Promise<{ name: string }[]> {
  return JSON.parse((await sb("POST", `object/list/${BUCKET}`,
    { prefix, limit: 100, sortBy: { column: "name", order: "asc" } })).toString("utf-8"));
}

export async function deleteObjects(names: string[]) {
  await sb("DELETE", `object/${BUCKET}`, { prefixes: names });
}

/** Device RPC (rest/v1/rpc/<name>) authenticated with the device id + key, as the Pi / gateway always did. */
export async function rpc(cfg: { supabase_url: string; anon_key: string; device_id: string; device_key: string;
                                 api_url?: string; pc_token?: string; device_name?: string },
                          name: string, args: Record<string, unknown> = {}) {
  // with api_url + pc_token (the company's PC token) the call goes through the website's API, filed under that
  // company, and this PC needs no database key; otherwise the direct call with the device key
  const viaApi = !!cfg.api_url && !!cfg.pc_token;
  const r = await fetch(viaApi ? `${cfg.api_url!.replace(/\/$/, "")}/api/pc/rpc/${name}` : cfg.supabase_url.replace(/\/$/, "") + `/rest/v1/rpc/${name}`, {
    method: "POST", signal: AbortSignal.timeout(10_000),
    headers: viaApi ? { Authorization: `Bearer ${cfg.pc_token}`, "Content-Type": "application/json" }
      : { apikey: cfg.anon_key, "Content-Type": "application/json" },
    body: JSON.stringify(viaApi ? { device: cfg.device_id, name: cfg.device_name, args }
      : { p_device: cfg.device_id, p_key: cfg.device_key, ...args }),
  });
  const txt = await r.text();
  if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status} ${txt.slice(0, 200)}`);
  return txt && txt !== "null" ? JSON.parse(txt) : null;
}

/** Binary object (pictures) in the same private bucket. */
export async function putBytes(name: string, data: Buffer, ctype = "image/jpeg") {
  await sb("POST", `object/${BUCKET}/${name}`, data, ctype, { "x-upsert": "true" });
}

export async function getBytes(name: string): Promise<Buffer | null> {
  try {
    return await sb("GET", `object/${BUCKET}/${name}`);
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return null;
    throw e;
  }
}
