// Sampling the live AI cameras and the room sensors (port of the sampling part of pcedge/ai_reports.py).
// Only text facts are kept (people, posture, activity, talking, objects, table monitor), in
// pcedge/reports/samples-YYYY-MM-DD.jsonl; room sensors go to env-YYYY-MM-DD.jsonl. No pictures.
import * as fs from "node:fs";
import { fmt, istDayStart, istDate } from "../common/time";
import { Counter, getOr, pyBool, pyFloorDiv, pyInt, pyMax, pyMin, pyOr, pyRound, pySum, pyStr, readText, splitLines, strSort } from "./py";
import { dataFile, httpJson, loadYaml, pcFile, rt } from "./runtime";

export type Dict = Record<string, any>;

/** nvr.yaml cameras by key, and the gateway port. */
export function cameras(): { cams: Record<string, Dict>; gport: number } {
  const cfg = loadYaml(pcFile("nvr.yaml"));
  const cams: Record<string, Dict> = {};
  for (const c of cfg.cameras) cams[c.key] = c;
  return { cams, gport: cfg.port ?? 8003 };
}

/** get(url): JSON from a local server (camera monitor, gateway, sensor), 6 s timeout. */
export const get = (url: string) => httpJson(url, 6000);

export const CATS: [string, string[]][] = [
  ["computer work", ["laptop", "typing", "keyboard", "computer", "monitor", "screen"]],
  ["phone", ["phone"]],
  ["conversation", ["talk", "discuss", "meeting", "group"]],
  ["eating / drinking", ["eat", "drink"]],
  ["reading / writing", ["read", "writ", "book"]],
  ["kitchen task", ["microwave", "sink", "fridge"]],
];

const personText = (p: Dict) =>
  [pyStr(pyOr(p.doing, "")), ...((pyOr(p.near, []) as unknown[]).map(pyStr))].join(" ").toLowerCase();

export function category(p: Dict): string {
  const text = personText(p);
  for (const [name, words] of CATS) {
    if (name === "kitchen task" && ["sitting", "lying"].includes(pyOr(p.posture, "?")))
      continue;                                       // sitting on the floor beside the fridge is not using it
    if (words.some((w) => text.includes(w))) return name;
  }
  if (pyBool(p.talking)) return "conversation";
  return "no task detected";
}

/** Which kitchen task (microwave / sink / fridge), for the lunch report's kitchen section. Only when standing or
 *  bending: people sitting on the floor next to the fridge were counted as 'at fridge' (9 Dec lunch). */
export function kitchenTask(p: Dict): string | null {
  if (["sitting", "lying"].includes(pyOr(p.posture, "?"))) return null;
  const text = personText(p);
  return ["microwave", "sink", "fridge"].find((k) => text.includes(k)) ?? null;
}

export async function takeSample(): Promise<Dict[]> {
  const { cams, gport } = cameras();
  let ai: string[];
  try {
    ai = (await get(`http://127.0.0.1:${gport}/api/cams`)).cams.filter((c: Dict) => pyBool(c.ai)).map((c: Dict) => c.key);
  } catch {
    return [];                                        // gateway not reachable (debug only in the Python version)
  }
  const now = rt.now();
  const rows: Dict[] = [];
  for (const key of ai) {
    let d: Dict;
    try {
      d = await get(`http://127.0.0.1:${cams[key].port}/api/cabin`);
    } catch {
      continue;
    }
    if (pyBool(d.camera_error)) continue;
    const people = ((pyOr(d.people, []) as Dict[])).filter((p) => (pyOr(p.seen_ago, 0) as number) < 10);
    const tb = await tableSample(cams[key].port);
    rows.push({
      t: pyRound(now), cam: key, room: cams[key].name, fps: d.fps ?? null,
      talk_ok: pyBool((pyOr(d.modules, {}) as Dict).face),
      n: pyInt(pyOr(d.in_cabin, people.length)),
      p: people.map((p) => {
        const k = kitchenTask(p);
        return { no: p.person_no ?? null, post: pyOr(p.posture, "?"), cat: category(p), talk: pyBool(p.talking), ...(k ? { kt: k } : {}) };
      }),
      obj: pyOr((pyOr(d.objects, {}) as Dict).current, {}),
      ...(pyBool(tb) ? { tbl: tb } : {}),
    });
  }
  return rows;
}

/** Table monitor of a lunch camera (pcedge/slot_overrides.yaml): state, seated, eating, food on the table, and
 *  each person number's sitting / meal time so far. Stored only in the local sample file; the AI gets team totals. */
export async function tableSample(port: number): Promise<Dict[] | null> {
  let d: Dict;
  try {
    d = await get(`http://127.0.0.1:${port}/api/tables`);
  } catch {
    return null;
  }
  if (!pyBool(d.enabled)) return null;
  const out: Dict[] = [];
  for (const t of (pyOr(d.tables, []) as Dict[])) {
    if (!pyBool(t.table_id)) continue;               // monitor still starting: no reading yet
    const seats = pyOr(t.seated, []) as Dict[];
    out.push({
      id: t.table_id, name: t.name ?? null, state: t.state ?? null,
      seated: seats.filter((x) => pyBool(x.seated_now)).length, eating: pyInt(pyOr(t.eating_count, 0)),
      food: strSort(new Set(pyOr(t.food_items, []) as string[])), related: strSort(new Set(pyOr(t.food_related, []) as string[])),
      seats: seats.map((x) => ({
        no: x.person_no ?? null, s: pyRound(pyOr(x.total_s, 0)), meals: pyOr(x.meals_today, 0),
        meal_s: pyRound(pyOr((pyOr(x.meal, {}) as Dict).duration_s, 0)),
      })),
    });
  }
  return out;
}

/** day: "YYYY-MM-DD" (IST). */
export const sampleFile = (day: string) => dataFile(`samples-${day}.jsonl`);

// ------------------------------------------------------------------ room sensors (pcedge/sensors.yaml)
export function sensors(): Dict[] {
  const f = pcFile("sensors.yaml");
  if (!fs.existsSync(f)) return [];
  return pyOr((pyOr(loadYaml(f), {}) as Dict).sensors, []) as Dict[];
}

export const SENSOR_STATE: Record<string, boolean> = {};   // sensor name -> ok: log only when it changes

/** One reading per sensor: {"t", "room", "sensor", "temp_c", "humidity"}. Failed sensors are skipped. */
export async function readSensors(): Promise<Dict[]> {
  const rows: Dict[] = [], now = pyRound(rt.now());
  for (const s of sensors()) {
    let d: Dict = {}, ok = false, url: string = "";
    if (!pyBool(s.urls) && !("url" in s)) throw new Error("'url'");     // KeyError in the Python version
    for (url of (pyOr(s.urls, [s.url]) as string[])) {   // first address that answers (IP first: .local names can fail on Windows)
      try {
        d = await get(url);
        break;
      } catch {
        d = {};
      }
    }
    try {
      ok = pyBool(d.ok) && d.temp_c !== null && d.temp_c !== undefined;
      if (ok) {
        const temp = typeof d.temp_c === "number" ? d.temp_c : Number(String(d.temp_c).trim());
        if (Number.isNaN(temp) && String(d.temp_c).trim().toLowerCase() !== "nan") throw new Error("could not convert to float");
        rows.push({ t: now, room: s.room, sensor: s.name, temp_c: temp, humidity: d.humidity ?? null });
      }
    } catch {
      ok = false;
    }
    if (SENSOR_STATE[s.name] !== ok) {
      SENSOR_STATE[s.name] = ok;
      (ok ? rt.log.info : rt.log.warn)(`sensor ${s.name} (${url}): ${ok ? "reading" : "no reading"}`);
    }
  }
  return rows;
}

export const envFile = (day: string) => dataFile(`env-${day}.jsonl`);

export type EnvRoom = {
  sensor: string; temp_c_avg: number; temp_c_min: number; temp_c_max: number; humidity_avg: number | null;
  now: { temp_c: number; humidity: number | null; at: string };
  _steps: Map<number, [number, number]>;
};

/** Room temperature/humidity for a period: averages, range and 10-minute steps (keyed like the timeline). */
export function envStats(t0: number, t1: number): Record<string, EnvRoom> {
  const rows = loadSamples(t0, t1, envFile);
  const byRoom = new Map<string, Dict[]>();
  for (const r of rows) getOr(byRoom, r.room, () => []).push(r);
  const out: Record<string, EnvRoom> = {};
  for (const [room, rs] of byRoom) {
    rs.sort((a, b) => a.t - b.t);
    const temps = rs.map((r) => r.temp_c as number);
    const hums = rs.filter((r) => r.humidity != null).map((r) => r.humidity as number);
    const steps = new Map<number, Dict[]>();
    for (const r of rs) getOr(steps, pyFloorDiv(r.t - t0, 600), () => []).push(r);
    const last = rs[rs.length - 1];
    const st = new Map<number, [number, number]>();
    for (const [b, v] of steps)
      st.set(b, [pyRound(pySum(v.map((x) => x.temp_c)) / v.length, 1),
        pyRound(pySum(v.filter((x) => x.humidity != null).map((x) => x.humidity)) / Math.max(1, v.filter((x) => x.humidity != null).length))]);
    out[room] = {
      sensor: "DHT11 (about +-2 C)",
      temp_c_avg: pyRound(pySum(temps) / temps.length, 1), temp_c_min: pyMin(temps), temp_c_max: pyMax(temps),
      humidity_avg: hums.length ? pyRound(pySum(hums) / hums.length) : null,
      now: { temp_c: last.temp_c, humidity: last.humidity ?? null, at: fmt(last.t, "%H:%M") },
      _steps: st,
    };
  }
  return out;
}

/** Rows with t0 <= t < t1 from the daily files (samples by default). */
export function loadSamples(t0: number, t1: number, fileFor: (day: string) => string = sampleFile): Dict[] {
  const out: Dict[] = [];
  const last = istDate(t1);
  for (let d = istDayStart(t0); istDate(d) <= last; d += 86400) {
    const f = fileFor(istDate(d));
    if (!fs.existsSync(f)) continue;
    for (const line of splitLines(readText(f))) {
      let s: Dict;
      try {
        s = JSON.parse(line);
      } catch {
        continue;
      }
      if (t0 <= s.t && s.t < t1) out.push(s);
    }
  }
  return out;
}

export { Counter };
