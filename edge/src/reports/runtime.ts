// Shared settings and the outside world (files folder, Supabase Storage, HTTP, clock, log) for the AI reports.
// Everything that talks to the outside goes through `rt`, so tests can point it at a temp folder and fakes.
import * as path from "node:path";
import YAML from "yaml";
import * as fs from "node:fs";
import { ENV, DATA, PC } from "../common/paths";
import { fileLog, Log } from "../common/log";
import { now } from "../common/time";
import { deleteObjects, getJson, listPrefix, putJson } from "../common/supabase";

export const SAMPLE_S = 20;
export const PERIOD = 3600;
export const OFFICE: [number, number] = [10, 18];   // office hours: hourly reports at 11:00 ... 18:00, each covering the hour before
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const WATCH_EVERY_S = 120, WATCH_KEEP_DAYS = 2;
export const MODEL = ENV.OPENROUTER_MODEL || "anthropic/claude-sonnet-5.5";

export const rt = {
  /** pcedge/reports: samples-*.jsonl, env-*.jsonl, report-*.json, schedule_state.json, watch/ */
  data: DATA,
  /** pcedge: nvr.yaml, sensors.yaml, office_map.yaml, ai_schedule.yaml, ai_selection.json, slots/ */
  pc: PC,
  log: fileLog("ai-reports") as Log,          // console only until ReportsService.start() adds the log file
  putJson, getJson, listPrefix, deleteObjects,
  fetch: (url: string, init?: RequestInit): Promise<Response> => fetch(url, init),
  now,
  /** ASK_PER_PERSON=1 in .env: per-person-number answers in "Ask the AI" (off by default, privacy). */
  perPerson: (ENV.ASK_PER_PERSON ?? "0") === "1",
};

/** yaml.safe_load: PyYAML reads YAML 1.1 (yes/no booleans, unquoted dates...), so this does too. */
export function loadYaml(file: string): any {
  return YAML.parse(fs.readFileSync(file, "utf-8"), { version: "1.1" });
}

export const pcFile = (...p: string[]) => path.join(rt.pc, ...p);
export const dataFile = (...p: string[]) => path.join(rt.data, ...p);

/** urllib's str(HTTPError) text, so failure messages read like the Python version's. */
export async function httpJson(url: string, timeoutMs: number, init: RequestInit = {}): Promise<any> {
  const r = await rt.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const txt = await r.text();
  if (!r.ok) throw new Error(`HTTP Error ${r.status}: ${r.statusText}`);
  return JSON.parse(txt);
}
