// One AI report of a period: numbers per room -> AI text -> report-<id>.json here and in Supabase Storage
// (reports/<id>.json + index.json). Port of make_report in pcedge/ai_reports.py.
import * as path from "node:path";
import { ENV, ROOT } from "../common/paths";
import { errText } from "../common/log";
import { fmt, isoIst, istDayStart } from "../common/time";
import { askAi, toGujarati } from "./ai";
import { dumps, pyBool, pyOr, pyRstrip, strSort, writeText } from "./py";
import { PERIOD, dataFile, rt } from "./runtime";
import { Dict, loadSamples } from "./samples";
import { aggregate, tableDetail } from "./stats";

/** datetime.fromtimestamp(t, IST).replace(hour=0, minute=0, second=0).timestamp(): midnight, microseconds kept
 *  (make_report and the "today" request do not clear them). */
export function dayStartKeepUs(t: number): number {
  let s = Math.floor(t);
  let us = Math.round((t - s) * 1e6);
  if (us >= 1e6) { s += 1; us -= 1e6; }
  return (istDayStart(s) * 1e6 + us) / 1e6;
}

const pick = (o: Dict, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

let lock: Promise<unknown> = Promise.resolve();

/** cams: only these cameras' samples (e.g. ["ch07"] for a Conference-room report). One report at a time. */
export function makeReport(t0: number, t1: number, kind: string, trigger: string, cams?: string[] | null): Promise<Dict | null> {
  const run = lock.then(() => makeReportNow(t0, t1, kind, trigger, cams));
  lock = run.catch(() => undefined);
  return run;
}

async function makeReportNow(t0: number, t1: number, kind: string, trigger: string, cams?: string[] | null): Promise<Dict | null> {
  let samples = loadSamples(t0, t1);
  if (pyBool(cams)) samples = samples.filter((x) => cams!.includes(x.cam));
  const special = kind === "lunch" || kind === "conference";
  const rid = fmt(t1, "%Y%m%d-%H%M%S") + (special ? `-${kind}` : "") + (trigger === "manual" ? "-m" : "");
  const meta: Dict = {
    id: rid, created_at: isoIst(rt.now()), trigger, kind, from: isoIst(t0, "minutes"), to: isoIst(t1, "minutes"), host: "pc",
  };
  let rep: Dict;
  if (!samples.length) {
    if (trigger !== "manual") {
      rt.log.info(`no camera data ${meta.from}-${meta.to}: no report`);
      return null;
    }
    rep = { ...meta, status: "no_data", title: "No camera data for this period",
      summary: "No AI camera was running, so there was nothing to analyse.", markdown: "", rooms: [] };
  } else {
    const stats = aggregate(samples, t0, t1);
    const day0 = dayStartKeepUs(t1);
    let dayStats: Dict | null = null;
    if (!["today", "lunch", "conference"].includes(kind) && t0 - day0 > PERIOD)
      dayStats = Object.fromEntries(Object.entries(aggregate(loadSamples(day0, t1), day0, t1))
        .map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([x]) => x !== "timeline_10min"))]));
    let extra = "";
    if (special) {                                    // per-person / food / timeline data section
      try {
        const [md, meal] = tableDetail(samples, t0, t1);
        extra = md;
        for (const [room, v] of Object.entries(meal))  // team-level meal times so the AI text matches the tables
          if (room in stats) stats[room].meal_estimate = v;
      } catch (e) {
        rt.log.warn(`detail section failed: ${errText(e)}`);
      }
    }
    try {
      const ai = await askAi(stats, t0, t1, kind, dayStats);
      rep = { ...meta, status: "ok", ...ai, rooms: strSort(Object.keys(stats)), stats };
      if (extra) rep.markdown = pyRstrip(rep.markdown) + "\n\n" + extra;
      try {
        rep.gu = await toGujarati(rep);               // Gujarati version for the language switch
      } catch (e) {
        rt.log.warn(`Gujarati translation failed: ${errText(e)}`);
      }
    } catch (e) {
      rt.log.warn(`AI request failed: ${errText(e)}`);
      rep = { ...meta, status: "failed", title: "Report could not be generated",
        summary: `The AI service did not answer (${errText(e, 120)}).`, markdown: "",
        rooms: strSort(Object.keys(stats)), stats };
    }
  }
  writeText(dataFile(`report-${rid}.json`), dumps(rep, { ensureAscii: false, indent: 1 }));
  await rt.putJson(`reports/${rid}.json`, rep);
  let idx = pyOr(await rt.getJson("index.json", []), []) as Dict[];
  idx = idx.filter((x) => x.id !== rid);
  idx.unshift({
    ...pick(rep, ["id", "created_at", "trigger", "kind", "from", "to", "status", "title", "summary", "rooms", "model", "cost_usd"]),
    title_gu: (pyOr(rep.gu, {}) as Dict).title ?? null, summary_gu: (pyOr(rep.gu, {}) as Dict).summary ?? null,
  });
  await rt.putJson("index.json", idx.slice(0, 500));
  rt.log.info(`report ${rid}: ${rep.title} (${rep.status})`);
  return rep;
}

/** The keys the service needs from the root .env; the Python version refused to start without them. */
export function missingEnv(): string | null {
  for (const k of ["OPENROUTER_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"])
    if (!ENV[k]) return `${path.join(ROOT, ".env")}: ${k} missing`;
  return null;
}

/** `ai_reports.py --now`: one report of the last hour (manual), printed like the Python version. */
export async function runNow(): Promise<Dict> {
  const miss = missingEnv();
  if (miss) throw new Error(miss);
  const now = rt.now();
  const rep = (await makeReport(now - PERIOD, now, "last hour", "manual"))!;
  const out = pick(rep, ["id", "status", "title", "summary", "cost_usd"]);
  console.log(dumps(out, { indent: 1 }));
  return out;
}
