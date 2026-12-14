// Supabase over plain HTTP (same calls as the Python services): Storage with the service key (AI reports bucket)
// and the device RPCs (claim_command / finish_command / ingest) with a device key.
import { ENV } from "./paths";

export const BUCKET = "ai-reports";

export class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

async function sb(method: string, p: string, body?: unknown, ctype = "application/json", extra: Record<string, string> = {}) {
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
