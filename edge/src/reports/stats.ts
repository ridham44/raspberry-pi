// Team-level numbers per room (all that the AI sees), the lunch / Conference data section, the office map and the
// report clock. Port of the deterministic part of pcedge/ai_reports.py: same numbers, same rounding, same text.
import * as fs from "node:fs";
import { errText } from "../common/log";
import { fmt, istTs, ist } from "../common/time";
import {
  Counter, cmp, getOr, numSort, pyBool, pyCapitalize, pyDumps, pyFloorDiv, pyInt, pyMax, pyMin, pyOr, pyRound, pyStr,
  pySum, readCsvDicts, strSort,
} from "./py";
import { OFFICE, SAMPLE_S, loadYaml, pcFile, rt } from "./runtime";
import { Dict, cameras, envStats } from "./samples";

export function pct(a: number, b: number): number {
  return b ? pyRound(100 * a / b, 1) : 0.0;
}

const hm = (t: number) => fmt(t, "%H:%M");
const fromEntries = (e: [unknown, unknown][]) => Object.fromEntries(e.map(([k, v]) => [pyKey(k), v]));
/** dict key as json.dumps writes it (None -> "null", True -> "true", 1.0 -> "1.0"). */
const pyKey = (k: unknown) => (k === null || k === undefined ? "null" : typeof k === "boolean" ? String(k) : String(k));

/** Camera key -> [room, view]. Cameras named "Development (view 2)" belong to the room "Development":
 *  several cameras on one room are combined, never added up. */
export function roomNames(): Record<string, [string, string]> {
  let cams: Record<string, Dict>;
  try {
    cams = cameras().cams;
  } catch {
    return {};
  }
  const out: Record<string, [string, string]> = {};
  for (const [k, c] of Object.entries(cams)) {
    const m = /^(.*?)\s*\(view (\d+)\)$/.exec(c.name);
    out[k] = m ? [m[1], c.name] : [c.name, c.name];
  }
  return out;
}

/** Team-level summary of each table (lunch cameras): how full, how much eating, what food, sitting and meal times.
 *  Sitting/meal times are per person number inside the table monitor, but only the distribution leaves this function. */
export function tableStats(ss: Dict[]): Record<string, Dict> {
  const tabs = new Map<unknown, Dict[]>();
  for (const x of ss)
    for (const t of (pyOr(x.tbl, []) as Dict[]).filter((t) => pyBool(t.id))) getOr(tabs, t.id, () => []).push(t);
  const out: Record<string, Dict> = {};
  for (const [tid, ts] of tabs) {
    const last = new Map<unknown, Dict>();
    for (const t of ts)                                       // latest value per person number (times only grow)
      for (const z of t.seats) if (z.no !== null && z.no !== undefined) last.set(z.no, z);
    const sat = numSort([...last.values()].filter((z) => z.s >= 60).map((z) => z.s / 60));
    const meals = numSort([...last.values()].filter((z) => z.meal_s >= 60).map((z) => z.meal_s / 60));
    const food = new Counter<string>(ts.flatMap((t) => [...t.food, ...t.related]));
    const med = (v: number[]) => (v.length ? pyRound(v[pyFloorDiv(v.length, 2)], 1) : null);
    out[pyKey(pyOr(ts[0].name, tid))] = {
      samples: ts.length,
      food_on_table_pct: pct(ts.filter((t) => pyBool(t.food)).length, ts.length),
      seated_avg: pyRound(pySum(ts.map((t) => t.seated)) / ts.length, 1), seated_peak: pyMax(ts.map((t) => t.seated)),
      eating_people_avg: pyRound(pySum(ts.map((t) => t.eating)) / ts.length, 1),
      eating_people_peak: pyMax(ts.map((t) => t.eating)),
      people_who_sat_1min_plus: sat.length,
      sitting_minutes: {
        median: med(sat), shortest: sat.length ? pyRound(sat[0], 1) : null,
        longest: sat.length ? pyRound(sat[sat.length - 1], 1) : null,
      },
      meals_seen: meals.length, meal_minutes_median: med(meals),
      items_seen_pct_of_time: fromEntries(food.mostCommon(10).map(([k, v]) => [k, pct(v, ts.length)])),
      states_pct: fromEntries(new Counter(ts.map((t) => t.state)).mostCommon().map(([k, v]) => [k, pct(v, ts.length)])),
    };
  }
  return out;
}

export function mmss(s: number): string {
  s = pyInt(pyRound(s));
  return s >= 60 ? `${pyFloorDiv(s, 60)} min ${String(((s % 60) + 60) % 60).padStart(2, "0")} s` : `${s} s`;
}

/** Rounded minutes for people-facing text: 'about 10 min' reads better than '9 min 49 s' for an estimate. */
export function mins(s: number): string {
  const m = s / 60;
  return m < 1 ? "under 1 min" : `about ${pyRound(m)} min`;
}

/** Sorted timestamps -> [[first, last], ...], joining points less than join_s apart. */
export function spans(times: number[], joinS = 300): [number, number][] {
  const out: [number, number][] = [];
  for (const t of numSort(times)) {
    if (out.length && t - out[out.length - 1][1] <= joinS) out[out.length - 1][1] = t;
    else out.push([t, t]);
  }
  return out;
}

export function overlap(a0: number, a1: number, sp: [number, number][]): number {
  return pySum(sp.map(([b0, b1]) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))));
}

export const DISH_WORDS = ["plate", "bowl", "tiffin", "lunch box", "roti", "rice", "food"];

export function cleanItem(x: string): string {
  return x.replaceAll("food on plate", "food on a plate").replaceAll("food on bowl", "food in a bowl");
}

/** datetime.fromisoformat(s).replace(tzinfo=IST).timestamp(): the wall-clock time read as IST (any offset ignored). */
function naiveIstTs(s: unknown): number {
  if (typeof s !== "string") throw new Error("fromisoformat: argument must be str");
  const m = /^(\d{4})-?(\d\d)-?(\d\d)(?:.(\d\d)(?::?(\d\d)(?::?(\d\d)(?:[.,](\d+))?)?)?(?:Z|[+-]\d\d(?::?\d\d(?::?\d\d(?:\.\d+)?)?)?)?)?$/s.exec(s);
  if (!m) throw new Error(`Invalid isoformat string: '${s}'`);
  const [y, mo, d, h, mi, se] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (mo < 1 || mo > 12 || d < 1 || d > dim || h > 23 || mi > 59 || se > 59) throw new Error(`Invalid isoformat string: '${s}'`);
  const us = m[7] ? Number(m[7].slice(0, 6).padEnd(6, "0")) : 0;
  return (istTs(y, mo, d, h, mi, se) * 1e6 + us) / 1e6;
}

/** datetime.combine(<IST date of t>, time.fromisoformat("HH:MM:SS"), IST).timestamp() */
function istTimeOnDay(t: number, hhmmss: string): number {
  const [h, mi, se] = hhmmss.split(":").map(Number);
  if (h > 23 || mi > 59 || se > 59) throw new Error(`Invalid isoformat string: '${hhmmss}'`);
  const x = ist(t);
  return istTs(x.year, x.month, x.day, h, mi, se);
}

type Ev = { n: number; food: Set<string>; eat: boolean };

/** Data section for lunch / Conference reports (asked for by the user, 9 Dec), built from the recorded numbers
 *  (samples + the camera's table_events CSV), not written by the AI. Returns [markdown, {room: team summary}].
 *
 *  Meal time per person = time that person sat at the table WHILE food was on it (an estimate the data supports).
 *  Hand-to-mouth bites are only seen when a hand and the face are both visible to the camera, so they are shown as
 *  'eating confirmed by camera', never as the meal length. Person numbers are the camera's anonymous ones, never
 *  names; the team summary that goes to the AI has no person numbers. */
export function tableDetail(ssIn: Dict[], t0: number, t1: number): [string, Record<string, Dict>] {
  const ss = ssIn.filter((s) => (pyOr(s.tbl, []) as Dict[]).some((t) => pyBool(t.id))).sort((a, b) => a.t - b.t);
  if (!ss.length) return ["", {}];
  const names = roomNames();
  const out: string[] = [];
  const summary: Record<string, Dict> = {};
  for (const cam of strSort(new Set(ss.map((s) => s.cam as string)))) {
    const cs = ss.filter((s) => s.cam === cam);
    const room = (names[cam] ?? [cs[0].room])[0];
    const floor = cs.some((s) => (s.tbl as Dict[]).some((t) => (pyOr(t.id, "") as string).includes("floor")));
    const area = floor ? "the lunch circle" : "the table";
    // ---- the camera's own event log: eating moments, food seen between samples, people count per minute
    const eat = new Map<number, [number, number | null, number | null][]>();   // person no -> [[start, end|None, bites]]
    const foodT: number[] = [];
    const evMin = new Map<string, Ev>();
    const f = pcFile("slots", cam, "logs", `table_events_${fmt(t0, "%Y%m%d")}.csv`);
    if (fs.existsSync(f)) {
      for (const r of readCsvDicts(f)) {
        let t: number;
        try {
          t = naiveIstTs(r.time);
        } catch {
          continue;
        }
        const notes = (pyOr(r.notes, "") as string);
        let m = /^Person (\d+) finished eating at (\d\d:\d\d:\d\d) \(meal \d+ min, (\d+) bites\)/.exec(notes);
        if (m && t0 <= t && t <= t1 + 900) {
          const end = istTimeOnDay(t0, m[2]);
          const ml = getOr(eat, pyInt(m[1]), () => []).filter((x) => x[1] === null && x[0] <= end);
          if (ml.length) { ml[ml.length - 1][1] = end; ml[ml.length - 1][2] = pyInt(m[3]); }
        }
        if (!(t0 <= t && t <= t1)) continue;
        const e = getOr(evMin, hm(t), (): Ev => ({ n: 0, food: new Set(), eat: false }));
        m = /^Person (\d+) started eating/.exec(notes);
        if (m) {
          getOr(eat, pyInt(m[1]), () => []).push([t, null, null]);
          foodT.push(t);
          e.eat = true;
        }
        const items = (pyOr(r.food_items, "") as string).split("|").filter((x) => x);
        if (items.length) {
          foodT.push(t);
          for (const x of items) e.food.add(x);
          for (const x of (pyOr(r.objects, "") as string).split("|"))
            if (["plate", "bowl", "tiffin", "cup", "bottle", "lunch box"].some((k) => x.includes(k))) e.food.add(x);
        }
        try {
          e.n = Math.max(e.n, pyInt(pyOr(r.person_count, 0)));
        } catch { /* ValueError: not a number */ }
      }
    }
    // camera data gaps (more than 2 minutes without a sample). The first sample after a gap carries the monitor's
    // frozen state from before it (seen 9 Dec: '3 seated' at 14:43 while the event log shows nobody), so it is only
    // used for the seat totals, not for food or the timeline.
    const gaps: [number, number][] = [];
    for (let i = 0; i < cs.length - 1; i++) if (cs[i + 1].t - cs[i].t > 120) gaps.push([cs[i].t, cs[i + 1].t]);
    const lead: [number, number] | null = cs[0].t - t0 > 120 ? [t0, cs[0].t] : null;
    const tail: [number, number] | null = t1 - cs[cs.length - 1].t > 120 ? [cs[cs.length - 1].t, t1] : null;
    const stale = new Set(gaps.map(([, b]) => b));
    // ---- samples: food / dishes seen, seat totals per person number
    const series = new Map<number, [number, number][]>();    // person no -> [(t, seat seconds)]
    for (const s of cs) {
      const tb = (s.tbl as Dict[]).filter((t) => pyBool(t.id));
      for (const t of tb)
        for (const z of (pyOr(t.seats, []) as Dict[]))
          if (z.no !== null && z.no !== undefined) getOr(series, z.no, () => []).push([s.t, pyOr(z.s, 0)]);
      if (stale.has(s.t)) continue;
      if (tb.some((t) => pyBool(t.food) || pyBool(t.eating)
        || (t.related as string[]).some((x) => DISH_WORDS.slice(0, 4).some((k) => x.includes(k)))))
        foodT.push(s.t);
    }
    let food: [number, number][] = [];
    for (const [a, b] of spans(foodT)) {                       // food seen just before and just after a camera
      if (food.length && gaps.some(([ga, gb]) => ga - 120 <= food[food.length - 1][1] && a <= gb + 120))   // outage: it stayed there
        food[food.length - 1][1] = b;
      else food.push([a, b]);
    }
    food = food.map(([a, b]) => [a, Math.max(b, a + 30)]);   // a single sighting still means ~one sample of food
    const foodS = pySum(food.map(([a, b]) => b - a));
    // ---- per person: sitting span, meal time (seated while food was on the table), bites seen
    type P = { no: number; st: number; en: number; sit: number; meal: number; open: boolean; eat: [number, number | null, number | null][] };
    const people: P[] = [];
    for (const [no, pts] of series) {
      const sEnd = pyMax(pts.map(([, v]) => v));
      if (sEnd < 60) continue;                                // passing through / a re-numbered short visit
      const prev: [number, number][] = [[0, -1], ...pts.slice(0, -1)];
      let rising = pts.filter(([, v], i) => v > prev[i][1]).map(([t, v]) => t - v);
      if (!rising.length) rising = [pts[0][0] - pts[0][1]];
      const st = Math.max(pyMin(rising), t0);                 // monitor numbers can lag; earliest is truest
      const en = Math.min(st + sEnd, t1);
      const meal = Math.min(overlap(st, en, food), sEnd);
      const inGap = [...gaps, ...(tail ? [tail] : [])].some(([a, b]) => a <= en && en <= b + 60);
      people.push({ no, st, en, sit: sEnd, meal, open: inGap, eat: pyOr(eat.get(no), []) as P["eat"] });
    }
    people.sort((a, b) => cmp(a.no, b.no));
    const short = [...series.values()].filter((pts) => pyMax(pts.map(([, v]) => v)) < 60).length;
    // when food was rarely visible (e.g. tiffins on the floor hidden by the circle), meal time falls back to sitting time
    const satS = pySum(people.map((p) => p.sit));
    const foodHidden = floor && satS > 0 && pySum(people.map((p) => p.meal)) < 0.25 * satS;
    for (const p of people) if (foodHidden) p.meal = p.sit;
    const rows: string[] = [];
    for (const p of people) {
      const bites = pySum(p.eat.map((x) => pyOr(x[2], 0) as number));
      let conf: string;
      if (p.eat.length) {
        const e0 = pyMin(p.eat.map((x) => x[0]));
        const e1 = pyMax(p.eat.map((x) => pyOr(x[1], x[0]) as number));
        conf = bites <= 1 || e1 - e0 < 60 ? `Yes, at ${hm(e0)}` : `Yes, ${hm(e0)}–${hm(e1)} (${pyStr(bites)} times)`;
      } else if (p.meal >= 60) conf = "Not visible from this camera angle";
      else conf = "–";
      const end = hm(p.en) + (p.open ? " or later*" : "");
      rows.push(`| Person ${pyStr(p.no)} | ${hm(p.st)}–${end} | ${mins(p.sit)} | `
        + `${p.meal >= 30 ? mins(p.meal) : "no food seen"} | ${conf} |`);
    }
    const meals = numSort(people.filter((p) => p.meal >= 60).map((p) => p.meal / 60));
    const med = meals.length ? pyRound(meals[pyFloorDiv(meals.length, 2)]) : null;
    // ---- minute by minute (samples first, the event log for minutes between samples)
    const by = new Map<string, Dict[]>();
    for (const s of cs) if (!stale.has(s.t)) getOr(by, hm(s.t), () => []).push(s);
    const tl: string[] = [];
    let miss: string | null = null;
    const m0 = pyFloorDiv(t0, 60) * 60;                       // the minute t0 falls in (IST is whole minutes from UTC)
    const nMin = pyInt(pyFloorDiv(t1 - m0, 60));
    for (let k = 0; k < nMin; k++) {
      const mt = m0 + k * 60;
      const key = hm(mt);
      const g = by.get(key), e = evMin.get(key);
      if (!g && !(e && (e.n || e.food.size || e.eat))) {
        miss = miss || key;
        continue;
      }
      if (miss) {
        const last = hm(mt - 60);
        tl.push(`| ${miss === last ? miss : miss + "–" + last} | – | – | – | no camera data |`);
        miss = null;
      }
      const tb = (g ?? []).flatMap((s) => (s.tbl as Dict[]).filter((t) => pyBool(t.id)));
      let seated: number = pyMax([...tb.map((t) => t.seated as number), 0]);
      if (!g && e) seated = e.n;
      const raw = new Set<string>(tb.flatMap((t) => [...t.food, ...t.related]));
      if (e) for (const x of e.food) raw.add(x);
      const items = strSort(new Set([...raw].map(cleanItem)));
      if (items.includes("food on a plate") && items.includes("plate")) items.splice(items.indexOf("plate"), 1);
      if (items.includes("food in a bowl") && items.includes("bowl")) items.splice(items.indexOf("bowl"), 1);
      const hasFood = overlap(mt, mt + 60, food) > 0;
      const eating = tb.some((t) => pyBool(t.eating)) || !!(e && e.eat);
      let what: string;
      if (foodHidden)                                         // food not visible on the floor: describe the circle
        what = seated ? "Lunch circle, " + (seated === 1 ? "1 person" : `${pyStr(seated)} people`) : "Empty";
      else
        what = seated >= 2 && hasFood ? "Meal together" : seated === 1 && hasFood ? "Meal, 1 person"
          : hasFood ? "Food on the table, nobody sitting" : seated ? "Sitting, no food" : "Empty";
      tl.push(`| ${key} | ${pyStr(seated)} | ${hasFood ? "yes" : foodHidden ? "not visible" : "–"} | ${items.join(", ") || "–"} | `
        + `${what}${eating ? " (eating seen)" : ""} |`);
    }
    if (miss) tl.push(`| ${miss}–${hm(m0 + (nMin - 1) * 60)} | – | – | – | no camera data |`);
    const allGaps = [...(lead ? [lead] : []), ...gaps, ...(tail ? [tail] : [])];
    const gapTxt = allGaps.map(([a, b]) => `${hm(a)}–${hm(b)}`).join(", ");
    const occ: [number, number][] = [];                       // union of everyone's sitting spans
    for (const [a, b] of people.map((p): [number, number] => [p.st, p.en]).sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
      if (occ.length && a <= occ[occ.length - 1][1]) occ[occ.length - 1][1] = Math.max(occ[occ.length - 1][1], b);
      else occ.push([a, b]);
    }
    const occFood = foodHidden ? pySum(occ.map(([a, b]) => b - a)) : pySum(occ.map(([a, b]) => overlap(a, b, food)));
    // ---- markdown
    const dishes = strSort(new Set(cs.flatMap((s) => (s.tbl as Dict[]).filter((t) => pyBool(t.id))
      .flatMap((t) => [...t.food, ...t.related].map(cleanItem)))));
    out.push(
      `### ${room}: each person`,
      `| Person | At ${area} | Sitting time | Meal time (estimate) | Eating confirmed by camera |`,
      "|---|---|---|---|---|", ...(rows.length ? rows : ["| – | – | – | – | – |"]), "",
      ("**How to read this.** *Meal time* = time the person sat at " + area + " while food was in front of the "
        + "group" + (foodHidden ? " (on the floor the tiffins were mostly hidden from the camera, so here it is the time sitting "
          + "in the circle during lunch)" : "")
        + ". *Eating confirmed by camera* = a hand-to-mouth movement was actually seen; it needs the face and "
        + "a hand both facing the camera, so for people sitting with their back or side to it, eating happens but "
        + "cannot be confirmed. Person numbers are the camera's anonymous numbers, not names."
        + (short ? ` ${short} very short visits (under 1 minute, e.g. walking past) are left out.` : "")
        + (people.some((p) => p.open) ? " \\* The person was still there when camera data stopped, so the real time is longer." : "")),
      "",
      `### ${room}: food and the table`,
      "| Measure | Value |", "|---|---|",
      `| Food on ${area} | ` + (food.length ? food.map(([a, b]) => `${hm(a)}–${hm(b)}`).join(", ") + ` (${mins(foodS)})`
        : floor ? "not visible to the camera (tiffins hidden inside the circle)" : "not seen") + " |",
      `| People who ${foodHidden ? "sat in the circle" : "sat with food"} | ${meals.length} |`,
      "| Typical meal time per person | " + (meals.length
        ? `about ${med} min (range ${pyRound(meals[0])}–${pyRound(meals[meals.length - 1])} min)` : "–") + " |",
      `| ${pyCapitalize(area.slice(4))} occupied${foodHidden ? "" : " with food"} | ${occFood ? mins(occFood) : "–"} |`,
      "| Dishes seen | " + (dishes.join(", ") || "–") + " |",
      `| Camera data missing | ${gapTxt || "none"} |`, "",
      `### ${room}: minute by minute`,
      `| Time | People at ${area} | Food | Seen on ${area} | What was happening |`,
      "|---|---|---|---|---|", ...tl, "",
    );
    summary[room] = {
      people_who_sat_1min_plus: people.length, people_who_sat_with_food: meals.length,
      meal_minutes_per_person: {
        typical: med, shortest: meals.length ? pyRound(meals[0]) : null,
        longest: meals.length ? pyRound(meals[meals.length - 1]) : null,
      },
      meal_time_method: foodHidden ? "time sitting in the lunch circle (food mostly hidden from the camera)"
        : "time seated while food was on the table",
      food_on_table: food.map(([a, b]) => `${hm(a)}-${hm(b)}`),
      people_with_eating_confirmed_by_camera: people.filter((p) => p.eat.length).length,
      camera_data_missing: allGaps.map(([a, b]) => `${hm(a)}-${hm(b)}`),
      note: "Eating is only confirmed by the camera when a face and a hand face it; people with their back to "
        + "the camera eat without being confirmed. Use meal_minutes_per_person as the meal length.",
    };
  }
  return ["## Data: people, food and timeline\n\n" + out.join("\n"), summary];
}

export const tableDetailMd = (ss: Dict[], t0: number, t1: number) => tableDetail(ss, t0, t1)[0];

/** Notable moments of a lunch (team level, with times): first person sitting down, the fullest circle and how long
 *  it stayed that full, most people eating at once, the liveliest 3 minutes of conversation, the last person
 *  sitting, and how big the sitting groups were. Only counts and times: no person numbers leave this function. */
export function lunchMoments(ss: Dict[]): Dict | null {
  const rows: [number, number, number, number, number][] = [];
  for (const s of ss) {
    const tb = (pyOr(s.tbl, []) as Dict[]).filter((t) => pyBool(t.id));
    if (tb.length)
      rows.push([s.t, pySum(tb.map((t) => t.seated)), pySum(tb.map((t) => t.eating)),
        pySum((s.p as Dict[]).map((p) => p.talk)), s.p.length]);
  }
  const sat = rows.filter((r) => r[1] > 0);
  if (!sat.length) return null;
  const peak = pyMax(rows.map((r) => r[1]));
  const out: Dict = {
    first_sat_down: hm(sat[0][0]), last_seen_sitting: hm(sat[sat.length - 1][0]),
    fullest_circle: {
      people_sitting: peak, first_at: hm(rows.find((r) => r[1] === peak)![0]),
      minutes_at_or_near_fullest: pyRound(rows.filter((r) => r[1] >= Math.max(1, peak - 1)).length * SAMPLE_S / 60),
    },
    group_size_pct_of_sitting_time: {
      "1 (alone)": pct(sat.filter((r) => r[1] === 1).length, sat.length),
      "2-3": pct(sat.filter((r) => 2 <= r[1] && r[1] <= 3).length, sat.length),
      "4+": pct(sat.filter((r) => r[1] >= 4).length, sat.length),
    },
  };
  const ep = pyMax(rows.map((r) => r[2]));
  if (ep) out.most_eating_at_once = { people: ep, at: hm(rows.find((r) => r[2] === ep)![0]) };
  const win = Math.max(3, pyRound(180 / SAMPLE_S));                // liveliest 3 minutes (avg 2+ people in view)
  let best: [number, number, number] | null = null;
  for (let i = 0; i < rows.length - win + 1; i++) {
    const w = rows.slice(i, i + win);
    const n = pySum(w.map((r) => r[4])), talk = pySum(w.map((r) => r[3]));
    if (n >= 2 * win && (best === null || talk / n > best[0])) best = [talk / n, w[0][0], n / win];
  }
  if (best && best[0] > 0)
    out.liveliest_conversation = { from: hm(best[1]), talking_pct: pyRound(100 * best[0]), people_avg: pyRound(best[2], 1) };
  return out;
}

export function aggregate(samples: Dict[], t0: number, t1: number): Record<string, Dict> {
  const names = roomNames();
  const env = envStats(t0, t1);
  const rooms = new Map<string, Dict[]>();
  for (const s of samples) getOr(rooms, (names[s.cam] ?? [s.room])[0], () => []).push(s);
  const out: Record<string, Dict> = {};
  for (const [room, ss] of [...rooms.entries()].sort((a, b) => cmp(a[0], b[0]))) {
    ss.sort((a, b) => a.t - b.t);
    const views = strSort(new Set(ss.map((s) => (names[s.cam] ?? [room, s.room])[1] as string)));
    const obs: Dict[] = ss.flatMap((s) => s.p);
    // one moment = one 20-second sample slot; with several views of one room the head-count is the
    // LARGEST view at that moment (the same people are seen from both sides), objects likewise
    const slots = new Map<number, Dict[]>();
    for (const s of ss) getOr(slots, pyFloorDiv(s.t, SAMPLE_S), () => []).push(s);
    const moments: { t: number; n: number; obj: Counter<string>; standing: number }[] = [];
    for (const k of numSort([...slots.keys()])) {
      const g = slots.get(k)!;
      const objsM = new Counter<string>();
      for (const s of g) for (const [o, v] of Object.entries(s.obj as Record<string, number>)) objsM.set(o, Math.max(objsM.of(o), v));
      moments.push({
        t: k * SAMPLE_S, n: pyMax(g.map((s) => s.n)), obj: objsM,
        standing: pyMax(g.map((s) => (s.p as Dict[]).filter((p) => p.post === "standing").length)),
      });
    }
    const n = moments.map((m) => m.n);
    const post = new Counter<string>(obs.map((p) => p.post)), cat = new Counter<string>(obs.map((p) => p.cat));
    const buckets = new Map<number, Dict[]>(), mb = new Map<number, typeof moments>();
    for (const s of ss) getOr(buckets, pyFloorDiv(s.t - t0, 600), () => []).push(s);        // 10-minute steps
    for (const m of moments) getOr(mb, pyFloorDiv(m.t - t0, 600), () => []).push(m);
    const timeline: Dict[] = [];
    const byT = new Map<number, Counter<string>>();         // whole degrees C -> team totals in those 10-min steps
    const er = env[room];
    for (const b of numSort([...buckets.keys()])) {
      const bs = buckets.get(b)!;
      const bo: Dict[] = bs.flatMap((s) => s.p);
      const bc = new Counter<string>(bo.map((p) => p.cat));
      const top = bc.mostCommon(1);
      const bm = pyOr(mb.get(b), [{ n: 0 }]) as { n: number }[];
      const step = er ? er._steps.get(b) : undefined;
      if (step && bo.length) {
        const acc = getOr(byT, pyRound(step[0]), () => new Counter<string>());
        const mbb = mb.get(b) ?? [];
        acc.add("obs", bo.length).add("cw", bc.of("computer work")).add("talk", bc.of("conversation"))
          .add("stand", bo.filter((p) => p.post === "standing").length).add("moments", mbb.length)
          .add("people", pySum(mbb.map((m) => m.n)));
      }
      timeline.push({
        from: fmt(t0 + b * 600, "%H:%M"),
        avg_people: pyRound(pySum(bm.map((m) => m.n)) / bm.length, 1),
        peak_people: pyMax(bm.map((m) => m.n)),
        standing_pct: pct(bo.filter((p) => p.post === "standing").length, bo.length),
        main_activity: top.length ? top[0][0] : "nobody in view",
        activity_pct: fromEntries(bc.mostCommon().map(([k, v]) => [k, pct(v, bo.length)])),
        ...(step ? { temp_c: step[0], humidity: step[1] } : {}),
      });
    }
    const objs = new Map<string, number>();
    for (const m of moments) for (const [k, v] of m.obj) objs.set(k, (objs.get(k) ?? 0.0) + v / moments.length);
    const perView = new Map<string, Set<unknown>>();
    for (const s of ss) for (const p of s.p) if (pyBool(p.no)) getOr(perView, s.cam, () => new Set()).add(p.no);
    const kt = obs.some((p) => pyBool(p.kt));
    const hasTbl = ss.some((x) => pyBool(x.tbl));
    const lm = hasTbl ? lunchMoments(ss) : null;
    out[room] = {
      cameras: views,
      minutes_observed: pyRound((moments[moments.length - 1].t - moments[0].t + SAMPLE_S) / 60, 1),
      samples: moments.length,
      avg_fps: pyRound(pySum(ss.map((s) => pyOr(s.fps, 0) as number)) / ss.length, 1),
      people_avg: pyRound(pySum(n) / n.length, 1), people_peak: pyMax(n), people_min: pyMin(n),
      room_occupied_pct: pct(n.filter((x) => x > 0).length, n.length),
      // person numbers are per camera: the room's estimate is the larger camera's count, not the sum
      approx_distinct_people: perView.size ? pyMax([...perView.values()].map((v) => v.size)) : 0,
      posture_pct: fromEntries(post.mostCommon().map(([k, v]) => [k, pct(v, obs.length)])),
      activity_pct: fromEntries(cat.mostCommon().map(([k, v]) => [k, pct(v, obs.length)])),
      talking_pct: ss.some((s) => pyBool(s.talk_ok)) ? pct(pySum(obs.map((p) => p.talk)), obs.length)
        : "not measured (talking detection is off on this machine)",
      moments_2plus_standing_pct: pct(moments.filter((m) => m.standing >= 2).length, moments.length),
      ...(kt ? {
        kitchen_tasks_pct_of_people_seen: fromEntries(new Counter(obs.filter((p) => pyBool(p.kt)).map((p) => p.kt))
          .mostCommon().map(([k, v]) => [k, pct(v, obs.length)])),
      } : {}),
      objects_avg: fromEntries([...objs.entries()].sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 0.3)
        .map(([k, v]) => [k, pyRound(v, 1)])),
      timeline_10min: timeline,
      ...(hasTbl ? { tables: tableStats(ss) } : {}),
      ...(lm ? { lunch_moments: lm } : {}),
      ...(er ? { environment: Object.fromEntries(Object.entries(er).filter(([k]) => k !== "_steps" && k !== "now")) } : {}),
      // team work at each room temperature (whole degrees): obs = person-observations, the weight for merging days
      ...(byT.size ? {
        by_temp: Object.fromEntries(numSort([...byT.keys()]).map((T) => {
          const a = byT.get(T)!;
          return [String(T), {
            minutes: pyRound(a.of("moments") * SAMPLE_S / 60), obs: a.of("obs"),
            computer_work_pct: pct(a.of("cw"), a.of("obs")), conversation_pct: pct(a.of("talk"), a.of("obs")),
            standing_pct: pct(a.of("stand"), a.of("obs")),
            people_avg: a.of("moments") ? pyRound(a.of("people") / a.of("moments"), 1) : 0,
          }];
        })),
      } : {}),
    };
  }
  return out;
}

// ------------------------------------------------------------------ the office map (pcedge/office_map.yaml)
/** The office map as compact text for the AI (re-read every time, so edits apply without a restart). */
export function officeMap(): string {
  try {
    const m = pyOr(loadYaml(pcFile("office_map.yaml")), {}) as Dict;
    const sel = pcFile("ai_selection.json");                 // the cameras switched on right now (website toggles)
    if (fs.existsSync(sel)) {
      try {
        const cams = JSON.parse(fs.readFileSync(sel, "utf-8")).cams;
        if (cams === undefined) throw new Error("'cams'");
        m.ai_cameras_now = cams;
      } catch { /* keep the map's fallback list */ }
    }
    const pick: Dict = {};
    for (const k of ["office", "rooms", "cameras", "ai_cameras_now"]) if (k in m) pick[k] = m[k];
    return pyDumps(pick, { ensureAscii: false });
  } catch (e) {
    rt.log.warn(`office map not read: ${errText(e)}`);
    return "";
  }
}

// ------------------------------------------------------------------ "Ask the AI": per person number (off by default)
/** Minutes per Person number per room, by activity (only used when ASK_PER_PERSON=1). */
export function personTable(samples: Dict[]): Dict[] {
  const t = new Map<string, { room: string; no: number; c: Counter<string> }>();
  for (const s of samples)
    for (const p of s.p)
      if (pyBool(p.no)) getOr(t, JSON.stringify([s.room, p.no]), () => ({ room: s.room, no: p.no, c: new Counter<string>() }))
        .c.add(p.cat, SAMPLE_S / 60);
  return [...t.values()].sort((a, b) => cmp(a.room, b.room) || cmp(a.no, b.no))
    .filter(({ c }) => c.total() >= 3)
    .map(({ room, no, c }) => ({
      room, person: `Person ${pyStr(no)}`, minutes_seen: pyRound(c.total(), 1),
      ...fromEntries(c.mostCommon().map(([k, v]) => [k, pyRound(v, 1)])),
    }));
}

// ------------------------------------------------------------------ report clock
/** Next full hour inside office time (first report 11:00 for 10-11, last 18:00 for 17-18). */
export function nextReportTime(t: number): number {
  let d = pyFloorDiv(t + 19800, 3600) * 3600 - 19800 + 3600;     // the IST hour t is in, plus one
  while (!(OFFICE[0] < ist(d).hour && ist(d).hour <= OFFICE[1])) d += 3600;
  return d;
}
