// Where everything lives on the office PC. The Node edge app keeps using the same folders and files as the
// Python version (pcedge/...), so data, logs and settings carry over unchanged.
import * as fs from "node:fs";
import * as path from "node:path";
import YAML from "yaml";

/** Repository root (…/RASPI2). edge/dist/common/paths.js -> ../../.. */
export const ROOT = path.resolve(__dirname, "..", "..", "..");
/** The office PC folder (settings, slots, logs, reports). */
export const PC = path.join(ROOT, "pcedge");
export const CABIN = path.join(ROOT, "cabin");
export const DATA = path.join(PC, "reports");
fs.mkdirSync(DATA, { recursive: true });

/** Secrets from the project .env (OPENROUTER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ...). */
export function readEnv(file = path.join(ROOT, ".env")): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (let line of fs.readFileSync(file, "utf-8").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}
export const ENV = readEnv();

export function readYaml<T = any>(file: string, fallback?: T): T {
  try {
    return YAML.parse(fs.readFileSync(file, "utf-8")) as T;
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
}

export type CamCfg = {
  key: string; name: string; device: string; port?: number; units?: string[];
  snapshot?: { url: string; user: string; password: string };
};
export type NvrCfg = {
  supabase_url: string; anon_key: string; device_id: string; device_key: string;
  units_mode?: string; slots_dir?: string; python?: string; host?: string; port?: number;
  video_url_file?: string; selection_file?: string; max_ai?: number; min_free_mb?: number;
  snapshot_every_s?: number; snapshot_width?: number; snapshot_workers?: number; host_kind?: string;
  cameras: CamCfg[];
};

/** pcedge/nvr.yaml (made by setup_pc.py): NVR login, device keys, cameras, ports. */
export function nvrCfg(): NvrCfg {
  return readYaml<NvrCfg>(process.env.NVR_CFG || path.join(PC, "nvr.yaml"));
}
