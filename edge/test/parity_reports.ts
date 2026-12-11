// Parity test: the TypeScript AI reports (src/reports) against the running Python original (pcedge/ai_reports.py),
// on the same real sample data, with the same fakes (no OpenRouter, no Supabase, no writes in pcedge/reports).
//
//   npx tsc -p tsconfig.build.json            (builds dist/reports)
//   npx tsc -p test/tsconfig.json             (builds dist/test/parity_reports.js)
//   node dist/test/parity_reports.js [tmpdir]
//
// It writes plan.json into a temp folder, copies the sample/env files to <tmp>/py_data and <tmp>/ts_data, runs
// test/parity_reports.py (Python side, writes py_out.json), runs the same plan here (ts_out.json), and compares
// every result in order (numbers by value: Python 5.0 and JavaScript 5 are equal; strings exactly; key order kept).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/* eslint-disable @typescript-eslint/no-require-imports */
const R: any = require("../reports/reports.service");
const T: any = require("../common/time");
const P: any = require("../common/paths");

const EDGE = path.resolve(__dirname, "..", "..");
const PY = path.join(P.CABIN, ".venv", "Scripts", "python.exe");
const tmp = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), "parity-reports-"));
const ist = (s: string) => T.parseIstIso(s);

// ------------------------------------------------------------------ the plan (same input for both sides)
const plan = {
  fixed_now: ist("2026-12-10T12:30:00"),
  windows: [
    { name: "lunch 9 Dec (ch09)", t0: ist("2026-12-09T13:00:00"), t1: ist("2026-12-09T14:00:00"), cams: ["ch09"], kind: "lunch", trigger: "schedule", report: true },
    { name: "conference 9 Dec (ch07)", t0: ist("2026-12-09T14:20:00"), t1: ist("2026-12-09T14:45:00"), cams: ["ch07"], kind: "conference", trigger: "manual", report: true },
    { name: "office hour 10 Dec", t0: ist("2026-12-10T11:00:00"), t1: ist("2026-12-10T12:00:00"), cams: null, kind: "last hour", trigger: "schedule", report: true },
    { name: "hour with room sensor 9 Dec (AI fails)", t0: ist("2026-12-09T10:00:00"), t1: ist("2026-12-09T11:00:00"), cams: null, kind: "last hour", trigger: "schedule", report: true, ai_fail: true },
    { name: "odd manual hour 9 Dec", t0: ist("2026-12-09T12:47:13") + 0.25, t1: ist("2026-12-09T13:47:13") + 0.25, cams: null, kind: "last hour", trigger: "manual", report: true },
    { name: "today 9 Dec", t0: ist("2026-12-09T00:00:00") + 0.5, t1: ist("2026-12-09T16:00:00"), cams: null, kind: "today", trigger: "manual", report: true },
    { name: "conference session 9 Dec", t0: ist("2026-12-09T14:22:13"), t1: ist("2026-12-09T15:38:09"), cams: ["ch07"], kind: "conference", trigger: "manual", report: true },
    { name: "rehearsal 8 Dec", t0: ist("2026-12-08T15:30:00"), t1: ist("2026-12-08T16:40:00"), cams: null, kind: "lunch", trigger: "manual", report: true },
    { name: "lunch 10 Dec (ch09)", t0: ist("2026-12-10T13:00:00"), t1: ist("2026-12-10T14:00:00"), cams: ["ch09"], kind: "lunch", trigger: "schedule", report: true },
    { name: "whole day 8 Dec", t0: ist("2026-12-08T00:00:00"), t1: ist("2026-12-09T00:00:00"), cams: null, kind: "today", trigger: "manual", report: false },
    { name: "no data (manual)", t0: ist("2026-12-11T03:00:00"), t1: ist("2026-12-11T04:00:00"), cams: null, kind: "last hour", trigger: "manual", report: true },
    { name: "no data (schedule)", t0: ist("2026-12-11T03:00:00"), t1: ist("2026-12-11T04:00:00"), cams: null, kind: "last hour", trigger: "schedule", report: true },
  ],
  next_times: ["2026-12-10T09:15:00", "2026-12-10T10:00:00", "2026-12-10T10:59:59", "2026-12-10T17:30:00",
    "2026-12-10T18:00:00", "2026-12-10T18:00:01", "2026-12-10T23:59:59", "2026-12-13T07:00:00"].map(ist).concat([ist("2026-12-10T12:59:59") + 0.999]),
  round_cases: [[0.5, null], [1.5, null], [2.5, null], [-2.5, null], [2.675, 2], [0.125, 2], [0.375, 2], [1.05, 1], [1.15, 1],
    [1.25, 1], [12.345, 2], [33.35, 1], [100 / 3, 1], [2 / 3, 1], [66.65, 1], [0.05, 1], [0.15, 1], [0.25, 1], [0.35, 1],
    [0.45, 1], [5.55, 1], [8.25, 1], [8.35, 1], [1234.5, null], [1235.5, null], [-0.04, 1], [99.95, 1], [7, 1], [0.0, 1]],
  repr_cases: [1e-5, 1e-4, 0.0001234, 1e15, 1e16, 1.5e16, 0.1 + 0.2, 123456789.123, 5, 26, 0.3, 1 / 3, 2.5e-7, 12345678901234567890],
  person_rows: [
    { doing: "Typing on LAPTOP" }, { doing: null, near: ["fridge"], posture: "sitting" }, { doing: "at the fridge", posture: "standing" },
    { near: ["Microwave", 3, null], posture: null }, { talking: true }, { doing: "", near: [], talking: 0 },
    { doing: "reading a book near the sink", posture: "bending" }, { doing: 5 }, { near: [true] }, { posture: "lying", near: ["sink"] },
    { doing: "group discussion", posture: "standing", near: ["fridge"] }, {},
  ],
  seed: {
    "index.json": [{ id: "20261201-110000", created_at: "2026-12-01T11:00:05+05:30", trigger: "schedule", kind: "last hour",
      from: "2026-12-01T10:00+05:30", to: "2026-12-01T11:00+05:30", status: "ok", title: "Earlier report", summary: "Seeded – earlier.",
      rooms: ["Development"], model: "x", cost_usd: 0.01, title_gu: null, summary_gu: null }],
    "days.json": {
      "2026-12-08": { Development: { cameras: ["Development"], minutes_observed: 120.0, samples: 360, people_avg: 2.0, people_peak: 5,
        activity_pct: { "computer work": 50.0, phone: 12.5 }, talking_pct: "not measured (talking detection is off on this machine)" } },
      "2026-12-09": { Kitchen: { people_avg: 0.5, lunch_moments: { liveliest_conversation: { from: "13:10", talking_pct: 20, people_avg: 3.0 } } } },
    },
    "qa.json": [{ id: "old-question-1", question: "old?", status: "ok" }],
    "reports/20261201-110000.json": { id: "20261201-110000", status: "ok", title: "Earlier report", summary: "Seeded – earlier.",
      markdown: "## Key takeaways\n- one\n\n## Data: people, food and timeline\n\n| a | b |\n|---|---|\n" },
  },
  questions: [
    { per_person: false, req: { type: "ask", id: "q-123456", question: "  How busy was Development today?  ", lang: "gu" } },
    { per_person: true, req: { type: "ask", id: "q_789012", question: "Who sat longest? ગુજરાતી", lang: null } },
    { per_person: false, req: { type: "ask", id: "bad id!", question: "x" } },
  ],
  translate: ["20261201-110000", "missing-report"],
  // fake local servers (gateway, camera monitors, room sensor, Supabase REST): raw JSON text, so 1.0 stays a float
  http: {
    "http://127.0.0.1:8003/api/cams": { body: '{"cams": [{"key": "ch07", "ai": false}, {"key": "ch09", "ai": true}, {"key": "ch08", "ai": 1}]}' },
    "http://127.0.0.1:8019/api/cabin": { body: '{"fps": 1.0, "in_cabin": 0, "modules": {"face": {"on": true}}, "people": [{"person_no": 3, "posture": "sitting", "doing": "eating from tiffin", "near": ["fridge"], "talking": true, "seen_ago": 0.4, "id": 11}, {"person_no": 4, "posture": null, "doing": "standing at the microwave", "near": [], "talking": false, "seen_ago": 2}, {"person_no": 5, "seen_ago": 12}], "objects": {"current": {"bottle": 2, "cup": 1}}, "camera_error": null}' },
    "http://127.0.0.1:8019/api/tables": { body: '{"enabled": true, "tables": [{"table_id": "kitchen_floor", "name": "Kitchen floor (lunch circle)", "state": "PERSON_AND_FOOD_PRESENT", "seated": [{"person_no": 3, "seated_now": true, "total_s": 125.5, "meals_today": 1, "meal": {"duration_s": 62.5}}, {"person_no": 6, "seated_now": false, "total_s": 30.4}], "eating_count": 1, "food_items": ["tiffin", "roti", "tiffin"], "food_related": ["plate"], "people_near": [{"id": 11, "relation": "seated", "posture": "sitting", "at_table": true}]}, {"table_id": null, "name": "starting"}]}' },
    "http://127.0.0.1:8019/video": { b64: mjpeg().toString("base64") },
    "http://127.0.0.1:8018/api/cabin": { body: '{"fps": 0.5, "in_cabin": 1, "modules": {}, "people": [{"person_no": 7, "posture": "sitting", "doing": "typing", "near": ["laptop"], "talking": false, "seen_ago": 1}], "objects": {"current": {}}}' },
    "http://127.0.0.1:8018/api/tables": { body: '{"enabled": false}' },
    "http://192.168.0.102/env": { body: '{"ok":true,"temp_c":26.0,"humidity":55,"uptime_s":12}' },
    "<supabase>/rest/v1/commands": { body: "" },
  } as Record<string, any>,
  loop_steps: [
    ...["sampler", "status", "dashboard", "schedule", "watch", "requests"].map((loop) => ({ loop, now: ist("2026-12-10T12:50:00") + 0.25 })),
    { loop: "schedule", now: ist("2026-12-10T14:06:00") }, { loop: "watch", now: ist("2026-12-10T14:06:00") },
  ],
};
Object.assign(plan.seed, {
  "requests/a1.json": { type: "ask", id: "req-ask-1", question: "How many people now?" },
  "requests/a2.json": { window: "today" }, "requests/a3.json": { window: "conference" },
  "requests/a4.json": { type: "translate", id: "20261201-110000" }, "requests/a5.json": { window: "lunch" }, "requests/a6.json": {},
});

/** An MJPEG stream: header, a 40 KB JPEG (no 0xFF inside), the next part. */
function mjpeg(): Buffer {
  const body = Buffer.alloc(40_000);
  let x = 12345;
  for (let i = 0; i < body.length; i++) { x = (x * 1103515245 + 12345) % 2147483648; body[i] = x % 255; }
  return Buffer.concat([Buffer.from("--frame\r\nContent-Type: image/jpeg\r\n\r\n"), Buffer.from([0xff, 0xd8]), body,
    Buffer.from([0xff, 0xd9]), Buffer.from("\r\n--frame\r\n")]);
}

// ------------------------------------------------------------------ data copies, Python side
fs.mkdirSync(tmp, { recursive: true });
for (const side of ["py_data", "ts_data"]) {
  const d = path.join(tmp, side);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  for (const f of fs.readdirSync(P.DATA)) if (/^(samples|env)-2026-12-(0[789]|10|11)\.jsonl$/.test(f)) fs.copyFileSync(path.join(P.DATA, f), path.join(d, f));
  fs.writeFileSync(path.join(d, "schedule_state.json"), R.pyDumps({
    "2026-12-01:lunch": { started: "2026-12-01T12:45:00+05:30", before: ["ch08"], ended: "2026-12-01T14:05:00+05:30" },
    "2026-12-09:conference-today": { started: "2026-12-09T14:22:13+05:30", before: ["ch08", "ch11"], ended: "2026-12-09T15:38:09+05:30" },
    "2026-12-10:conference-x": { started: "2026-12-10T12:10:00+05:30" },
  }, { indent: 1 }).replace(/\n/g, "\r\n"));
  for (const [dir, file] of [["2026-12-01", "old.jpg"], ["2026-12-09", "keep.jpg"]]) {
    fs.mkdirSync(path.join(d, "watch", dir), { recursive: true });
    fs.writeFileSync(path.join(d, "watch", dir, file), "x");
  }
}
// written like Python json.dumps writes Storage objects (floats keep ".0"), so the seed reads back as Python floats
fs.writeFileSync(path.join(tmp, "plan.json"), R.dumps(plan), "utf-8");
execFileSync(PY, [path.join(EDGE, "test", "parity_reports.py"), tmp], { stdio: "inherit" });

// ------------------------------------------------------------------ TypeScript side, same fakes
const LOGS: [string, string][] = [], REQS: any[] = [], PUTS: any[] = [], MODE = { fail: false };
const STORE: Record<string, any> = JSON.parse(JSON.stringify(plan.seed));
const clone = (x: any) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
(globalThis as any).fetch = async () => { throw new Error("global fetch blocked by parity test"); };
const rt = R.rt;
rt.data = path.join(tmp, "ts_data");
rt.now = () => plan.fixed_now;
rt.log = { info: (m: string) => LOGS.push(["INFO", m]), warn: (m: string) => LOGS.push(["WARNING", m]), error: (m: string) => LOGS.push(["ERROR", m]) };
rt.getJson = async (name: string, d: any = null) => (name in STORE ? clone(STORE[name]) : d);
rt.putJson = async (name: string, obj: any) => { STORE[name] = clone(obj); PUTS.push([name, clone(obj)]); };
rt.listPrefix = async (prefix: string) =>
  Object.keys(STORE).sort().filter((k) => k.startsWith(prefix)).map((k) => ({ name: k.slice(prefix.length) }));
rt.deleteObjects = async (names: string[]) => { for (const n of names) delete STORE[n]; PUTS.push(["DELETE", names]); };
const CALLS: any[] = [];
const SB = (P.ENV.SUPABASE_URL || "").replace(/\/+$/, "");
function fakeAnswer(body: any) {
  const system = body.messages[0].content, user = body.messages[1].content;
  let content: string;
  if (system === R.prompts.GU_SYSTEM) content = "Sure:\n```json\n" + user + "\n```";
  else if (system.startsWith("You answer questions")) content = "  Answer: **3 people** on average.\n- one\n";
  else content = "TITLE:  Parity check report  \nSUMMARY: Everything matched the camera numbers.\r\n\n## Key takeaways\n"
    + "- Calm hour.\n- SUMMARY: not a header here\nTITLE: second title line\n\n## Data quality and limits\n"
    + "Camera estimates.\n\n";
  return { model: "test/model-1", choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 200, cost: 0.0123 } };
}
rt.fetch = async (url: string, init?: RequestInit) => {
  if (!url.startsWith("https://openrouter.ai/")) {          // fake local servers / Supabase REST; nothing real
    const shown = SB ? url.replace(SB, "<supabase>") : url;
    CALLS.push([init?.method ?? "GET", shown, init?.body ? JSON.parse(String(init.body)) : null]);
    const h = plan.http[shown];
    if (!h) throw new Error("blocked by parity test");
    if (h.status) return new Response("", { status: h.status, statusText: "Internal Server Error" });
    return new Response(h.body !== undefined ? h.body : Buffer.from(h.b64, "base64"));
  }
  const body = JSON.parse(String(init!.body));
  REQS.push(body);
  if (MODE.fail) return new Response("{}", { status: 500, statusText: "Internal Server Error" });
  return new Response(JSON.stringify(fakeAnswer(body)), { status: 200 });
};
const step = () => { LOGS.length = 0; REQS.length = 0; PUTS.length = 0; CALLS.length = 0; };
const captured = () => ({ requests: clone(REQS), puts: clone(PUTS), logs: clone(LOGS), calls: clone(CALLS) });
const envConv = (e: Record<string, any>) => Object.fromEntries(Object.entries(e).map(([room, x]) => [room, {
  ...Object.fromEntries(Object.entries(x).filter(([k]) => k !== "_steps")),
  _steps: Object.fromEntries([...(x._steps as Map<number, number[]>)].map(([b, v]) => [String(Math.trunc(b)), v])),
}]));

async function tsSide() {
  const C = R.prompts;
  const out: Record<string, any> = {
    constants: { SYSTEM: C.SYSTEM, LUNCH_SYSTEM: C.LUNCH_SYSTEM, CONFERENCE_SYSTEM: C.CONFERENCE_SYSTEM, ASK_SYSTEM: C.ASK_SYSTEM,
      RULE_TEAM: C.RULE_TEAM, RULE_PERSON: C.RULE_PERSON, GU_SYSTEM: C.GU_SYSTEM, MODEL: R.MODEL, SAMPLE_S: R.SAMPLE_S, PERIOD: R.PERIOD },
    cats: R.CATS,
    room_names: R.roomNames(),
    office_map: R.officeMap(),
    next_report_time: plan.next_times.map(R.nextReportTime),
    round: plan.round_cases.map(([x, n]) => (n === null ? R.pyRound(x) : R.pyRound(x, n))),
    repr: plan.repr_cases.map(R.pyFloatRepr),
    edge_persons: plan.person_rows.map((p) => [R.category(p), R.kitchenTask(p)]),
  };
  for (const w of plan.windows) {
    const { t0, t1, cams } = w;
    let ss: any[] = R.loadSamples(t0, t1);
    if (cams) ss = ss.filter((x) => cams.includes(x.cam));
    const srt = [...ss].sort((a, b) => a.t - b.t);
    const raw = ss.flatMap((s) => s.p.map((p: any) => ({ doing: p.cat, near: Object.keys(s.obj).slice(0, 2), posture: p.post, talking: p.talk })));
    const r: Record<string, any> = {
      n_samples: ss.length, samples: ss, aggregate: R.aggregate(ss, t0, t1), table_stats: R.tableStats(srt),
      table_detail: R.tableDetail(ss, t0, t1), lunch_moments: R.lunchMoments(srt), env_stats: envConv(R.envStats(t0, t1)),
      person_table: R.personTable(ss), category: raw.map(R.category), kitchen_task: raw.map(R.kitchenTask),
    };
    if (w.report) {
      step();
      MODE.fail = !!(w as any).ai_fail;
      let rep: any = null, raised = false;
      try { rep = await R.makeReport(t0, t1, w.kind, w.trigger, cams); } catch { raised = true; }
      const f = rep ? path.join(rt.data, `report-${rep.id}.json`) : null;
      r.make_report = { ret: rep, raised, file: f && fs.existsSync(f) ? fs.readFileSync(f).toString("utf-8") : null, ...captured() };
      MODE.fail = false;
    }
    out["w:" + w.name] = r;
  }
  for (const [i, q] of plan.questions.entries()) {
    step();
    rt.perPerson = q.per_person;
    await R.answerQuestion(q.req);
    out[`question${i}`] = captured();
  }
  for (const rid of plan.translate) {
    step();
    await R.translateReport(rid);
    out["translate:" + rid] = captured();
  }
  const once: Record<string, [string, () => Promise<void>]> = {
    sampler: ["sample", R.sampleOnce], status: ["status", R.statusOnce], dashboard: ["dashboard", R.dashboardOnce],
    schedule: ["schedule", R.scheduleOnce], watch: ["watch", R.watchOnce], requests: ["requests", R.requestsOnce],
  };
  for (const [i, s] of plan.loop_steps.entries()) {
    step();
    rt.now = () => s.now;
    const [name, body] = once[s.loop];
    try { await body(); } catch (e) { rt.log.warn(`${name}: ${(e as Error).message}`); }
    out[`loop${i}:${s.loop}`] = captured();
  }
  rt.now = () => plan.fixed_now;
  out.store = STORE;
  return out;
}

// ------------------------------------------------------------------ compare
function firstDiff(a: any, b: any, p: string): string | null {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return `${p}: ${JSON.stringify(a)?.slice(0, 80)} vs ${JSON.stringify(b)?.slice(0, 80)}`;
    if (a.length !== b.length) return `${p}: length ${a.length} vs ${b.length}`;
    for (let i = 0; i < a.length; i++) { const d = firstDiff(a[i], b[i], `${p}[${i}]`); if (d) return d; }
    return null;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.join("\u0000") !== kb.join("\u0000")) return `${p}: keys ${JSON.stringify(ka).slice(0, 200)} vs ${JSON.stringify(kb).slice(0, 200)}`;
    for (const k of ka) { const d = firstDiff(a[k], b[k], `${p}.${k}`); if (d) return d; }
    return null;
  }
  if (typeof a === "string" && typeof b === "string" && a !== b) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return `${p}: strings differ at char ${i}: py ${JSON.stringify(a.slice(Math.max(0, i - 40), i + 60))} vs ts ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 60))}`;
  }
  return a === b ? null : `${p}: py ${JSON.stringify(a)} vs ts ${JSON.stringify(b)}`;
}

(async () => {
  const ts = clone(await tsSide());
  fs.writeFileSync(path.join(tmp, "ts_out.json"), JSON.stringify(ts), "utf-8");
  const py = JSON.parse(fs.readFileSync(path.join(tmp, "py_out.json"), "utf-8"));
  let bad = 0;
  // every file each side left in its data folder (report-*.json, samples/env lines, schedule_state.json, watch/)
  const files = (root: string) => {
    const o: Record<string, string> = {};
    const walk = (d: string) => { for (const n of fs.readdirSync(d).sort()) { const f = path.join(d, n);
      if (fs.statSync(f).isDirectory()) walk(f); else o[path.relative(root, f).replace(/\\/g, "/")] = fs.readFileSync(f).toString("base64"); } };
    walk(root);
    return o;
  };
  py.files = files(path.join(tmp, "py_data"));
  ts.files = files(path.join(tmp, "ts_data"));
  const line = (name: string, d: string | null) => { if (d) bad++; console.log(`${d ? "DIFF " : "same "} ${name}${d ? "\n       " + d : ""}`); };
  for (const k of Object.keys(py)) {
    if (!(k in ts)) { line(k, "missing on the TypeScript side"); continue; }
    if (k.startsWith("w:")) {
      for (const sub of Object.keys(py[k])) {
        if (sub === "make_report") {
          for (const part of Object.keys(py[k][sub])) line(`${k} / make_report.${part}`, firstDiff(py[k][sub][part], ts[k][sub]?.[part], part));
        } else line(`${k} / ${sub}`, firstDiff(py[k][sub], ts[k][sub], sub));
      }
    } else line(k, firstDiff(py[k], ts[k], k));
  }
  console.log(`\n${bad ? bad + " DIFFERENCES" : "ALL IDENTICAL"}  (outputs in ${tmp})`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
