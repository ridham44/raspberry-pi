// The AI calls (OpenRouter): the report, "Ask the AI" questions from the website, and the Gujarati version.
// Port of ask_ai / chat / answer_question / to_gujarati / translate_report in pcedge/ai_reports.py.
import { ENV } from "../common/paths";
import { errText } from "../common/log";
import { fmt, isoIst, istDayStart } from "../common/time";
import { ASK_GU, ASK_SYSTEM, CONFERENCE_SYSTEM, GU_SYSTEM, LUNCH_SYSTEM, RULE_PERSON, RULE_TEAM, SYSTEM } from "./prompts";
import { cmp, dumps, pyBool, pyDumps, pyOr, pyRstrip, pyStr, pyStrip } from "./py";
import { MODEL, httpJson, rt } from "./runtime";
import { Dict, loadSamples } from "./samples";
import { aggregate, officeMap, personTable } from "./stats";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

/** POST to OpenRouter (180 s), the JSON answer. */
async function openrouter(body: Dict): Promise<Dict> {
  return httpJson(OPENROUTER_URL, 180_000, {
    method: "POST", body: JSON.stringify(body),
    headers: { Authorization: "Bearer " + ENV.OPENROUTER_API_KEY, "Content-Type": "application/json", "X-Title": "Team behaviour reports" },
  });
}

/** The request ask_ai sends (system prompt by kind, the user prompt with the numbers), without sending it. */
export function askAiRequest(stats: Dict, t0: number, t1: number, kind: string, dayStats: Dict | null): Dict {
  const window = `${fmt(t0, "%d %b %Y %H:%M")} to ${fmt(t1, "%H:%M")} IST`;
  const user = (`Report period: ${window} (${kind}).\n`
    + "Activity categories come from pose + objects near each person: 'computer work' = at a laptop/keyboard, "
    + "'no task detected' = present but no recognisable activity. A room listed with several 'cameras' is ONE "
    + "room seen from several angles: its people counts already take the larger view, never the sum.\n"
    + "'environment' and the timeline's temp_c/humidity come from a room sensor (DHT11, about +-2 C). Mention "
    + "comfort when it matters (e.g. above ~27 C or humidity above ~65%), and relate it to team activity only "
    + "cautiously: afternoons are both warmer and the usual post-lunch dip, so one day cannot show cause.\n"
    + (officeMap() ? "Office map (what each camera faces; use it to interpret rooms, e.g. lunch in the Conference room is "
      + `normal):\n${officeMap()}\n` : "") + "\n"
    + `Numbers per room for this period:\n${dumps(stats, { indent: 1 })}\n\n`
    + (pyBool(dayStats) ? `For context, the day so far (same format, without timeline):\n${dumps(dayStats, { indent: 1 })}\n` : ""));
  return {
    model: MODEL, temperature: 0.3, max_tokens: ["lunch", "conference"].includes(kind) ? 2600 : 1600,
    usage: { include: true },
    messages: [{ role: "system", content: ({ lunch: LUNCH_SYSTEM, conference: CONFERENCE_SYSTEM } as Dict)[kind] ?? SYSTEM },
      { role: "user", content: user }],
  };
}

/** Title / summary / markdown out of the AI's answer ("TITLE: ...", "SUMMARY: ..." lines, then the report). */
export function parseReport(res: Dict): Dict {
  const text = pyStrip(res.choices[0].message.content);
  // Python re.M: ^ after "\n" only, $ before "\n" only, . anything but "\n"
  const title = /(?<![^\n])TITLE:\s*([^\n]+)(?![^\n])/.exec(text);
  const summ = /(?<![^\n])SUMMARY:\s*([^\n]+)(?![^\n])/.exec(text);
  const bodyMd = pyStrip(text.replace(/(?<![^\n])(TITLE|SUMMARY):[^\n]*\n?/g, ""));
  const u = pyOr(res.usage, {}) as Dict;
  return {
    title: title ? pyStrip(title[1]) : "Team behaviour report",
    summary: summ ? pyStrip(summ[1]) : "", markdown: bodyMd, model: "model" in res ? res.model : MODEL,
    tokens_in: u.prompt_tokens ?? null, tokens_out: u.completion_tokens ?? null, cost_usd: u.cost ?? null,
  };
}

export async function askAi(stats: Dict, t0: number, t1: number, kind: string, dayStats: Dict | null): Promise<Dict> {
  return parseReport(await openrouter(askAiRequest(stats, t0, t1, kind, dayStats)));
}

export async function chat(system: string, user: string, maxTokens = 1600, temperature = 0.2): Promise<[string, unknown]> {
  const res = await openrouter({
    model: MODEL, temperature, max_tokens: maxTokens, usage: { include: true },
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
  });
  return [pyStrip(res.choices[0].message.content), (pyOr(res.usage, {}) as Dict).cost ?? null];
}

// ------------------------------------------------------------------ "Ask the AI" (questions from the website)
// Per-person-number answers (Person 77 in Development: minutes on phone, laptop...) are OFF unless
// ASK_PER_PERSON=1 in .env: the study's privacy rules say no individual scores or rankings, and the person
// numbers are pseudonymous, reset daily, and not always reliable (one real person can get several numbers).
export async function answerQuestion(req: Dict): Promise<void> {
  const q = [...pyStrip(pyStr(pyOr(req.question, "")))].slice(0, 500).join("");
  const qid = pyStr(pyOr(req.id, Math.trunc(rt.now() * 1000)));
  if (!/^[\p{L}\p{N}_-]{6,40}$/u.test(qid) || !q) return;
  const now = rt.now();
  const day0 = istDayStart(rt.now());
  const samples = loadSamples(day0, now);
  const ctx: Dict = {
    now: fmt(rt.now(), "%d %b %Y %H:%M IST"),
    office_map: officeMap() || "not available",
    today_by_room: samples.length ? aggregate(samples, day0, now) : "no camera data today",
    previous_days: Object.fromEntries(Object.entries(pyOr(await rt.getJson("days.json", {}), {}) as Dict)
      .sort((a, b) => cmp(a[0], b[0])).slice(-7)),
    recent_reports: (pyOr(await rt.getJson("index.json", []), []) as Dict[]).slice(0, 6)
      .map((m) => Object.fromEntries(["from", "to", "title", "summary"].map((k) => [k, m[k] ?? null]))),
  };
  if (rt.perPerson && samples.length) ctx.per_person_today = personTable(samples);
  let system = ASK_SYSTEM.replace("{person_rule}", rt.perPerson ? RULE_PERSON : RULE_TEAM);
  const rec: Dict = { id: qid, question: q, asked_at: isoIst(rt.now()), per_person: rt.perPerson };
  try {
    if (req.lang === "gu") system += ASK_GU;
    const [answer, cost] = await chat(system, `Data:\n${dumps(ctx)}\n\nQuestion: ${q}`, 1200);
    Object.assign(rec, { status: "ok", answer, model: MODEL, cost_usd: cost, lang: pyOr(req.lang, "en") });
  } catch (e) {
    Object.assign(rec, { status: "failed", answer: `The AI service did not answer (${errText(e, 120)}). Please try again.` });
  }
  rec.answered_at = isoIst(rt.now());
  const qa = (pyOr(await rt.getJson("qa.json", []), []) as Dict[]).filter((x) => x.id !== qid);
  await rt.putJson("qa.json", [rec, ...qa].slice(0, 100));
  rt.log.info(`answered question ${qid} (${rec.status})`);
}

// ------------------------------------------------------------------ Gujarati version of a report
const DATA_SECTION = "## Data: people, food and timeline";

/** Gujarati version of a report (title, summary, markdown), or null. */
export async function toGujarati(rep: Dict): Promise<Dict | null> {
  const src: Dict = {};
  for (const k of ["title", "summary", "markdown"]) src[k] = pyOr(rep[k], "");
  // the long data tables (numbers / times) do not fit in one translated answer: they stay as they are
  const md = src.markdown as string;
  const i = md.indexOf(DATA_SECTION);
  const sep = i >= 0 ? DATA_SECTION : "", data = i >= 0 ? md.slice(i + DATA_SECTION.length) : "";
  if (i >= 0) src.markdown = md.slice(0, i);
  const [text, cost] = await chat(GU_SYSTEM, pyDumps(src, { ensureAscii: false }), 8000);
  const m = /\{[\s\S]*\}/.exec(text);
  const out = m ? JSON.parse(m[0]) : null;
  if (pyBool(out) && typeof out === "object" && !Array.isArray(out) && Object.keys(src).every((k) => k in out)) {
    out.markdown = pyRstrip(out.markdown) + (sep ? "\n\n" + sep + data : "");
    return { title: out.title, summary: out.summary, markdown: out.markdown, cost_usd: cost };
  }
  return null;
}

export async function translateReport(rid: string): Promise<void> {
  const rep = await rt.getJson(`reports/${rid}.json`);
  if (!pyBool(rep) || pyBool(rep.gu) || rep.status !== "ok") return;
  rep.gu = await toGujarati(rep);
  await rt.putJson(`reports/${rid}.json`, rep);
  const idx = pyOr(await rt.getJson("index.json", []), []) as Dict[];
  for (const x of idx)
    if (x.id === rid && pyBool(rep.gu)) { x.title_gu = rep.gu.title; x.summary_gu = rep.gu.summary; }
  await rt.putJson("index.json", idx);
  rt.log.info(`report ${rid} translated to Gujarati`);
}
