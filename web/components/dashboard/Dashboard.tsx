"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import Button, { Spinner } from "@/components/ui/Button";
import Icon, { type IconName } from "@/components/ui/Icon";
import Segmented from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Feedback";
import { StatusDot } from "@/components/ui/Badge";
import { useToast } from "@/components/ui/Toast";
import { STR, EXAMPLES, actName, type Key, type Lang } from "@/lib/reportsI18n";

/* The office dashboard (home page): today's team behaviour from the live camera analysis, the AI reports
   written from it, and "Ask the AI". Data comes from pcedge/ai_reports.py via /api/ai-reports and /api/ai-ask. */

const LangCtx = createContext<Lang>("en");
const useLang = () => { const l = useContext(LangCtx); return { lang: l, t: (k: Key) => STR[l][k] }; };

// ------------------------------------------------------------------ data shapes (written by pcedge/ai_reports.py)
type Step = { from: string; avg_people: number; peak_people?: number; standing_pct: number; main_activity: string; activity_pct?: Record<string, number>;
  temp_c?: number; humidity?: number };
type Env = { temp_c_avg: number; temp_c_min: number; temp_c_max: number; humidity_avg: number | null;
  now: { temp_c: number; humidity: number | null; at: string } };
type Room = { minutes_observed: number; samples: number; people_avg: number; people_peak: number; room_occupied_pct: number; cameras?: string[];
  posture_pct: Record<string, number>; activity_pct: Record<string, number>; objects_avg?: Record<string, number>; timeline_10min?: Step[];
  by_temp?: Record<string, TempBin> };
type TempBin = { minutes: number; obs: number; computer_work_pct: number; conversation_pct: number; standing_pct: number; people_avg: number };
export type Meta = { id: string; created_at: string; trigger: "schedule" | "manual"; kind: string; from: string; to: string;
  status: "ok" | "failed" | "no_data"; title: string; summary: string; rooms: string[]; model?: string; cost_usd?: number | null;
  title_gu?: string | null; summary_gu?: string | null };
export type Report = Meta & { markdown: string; stats?: Record<string, Room>; gu?: { title: string; summary: string; markdown: string } | null };
type Status = { at: string; model: string; rooms_now: string[]; next_report: string } | null;
type Today = { date: string; at: string; rooms: Record<string, Room>; env?: Record<string, Env> } | null;
type Row = Record<string, number | string>;

// ------------------------------------------------------------------ colour follows the entity, fixed order (validated palette in globals.css)
const ACTS = ["computer work", "phone", "conversation", "eating / drinking", "reading / writing", "no task detected"] as const;
const ACT_COLOR: Record<string, string> = {
  "computer work": "var(--series-1)", phone: "var(--series-2)", conversation: "var(--series-3)",
  "eating / drinking": "var(--series-4)", "reading / writing": "var(--series-5)", "no task detected": "var(--series-neutral)",
};
const ROOM_SLOTS = ["Development", "Operation", "Conference", "Main entry", "Kitchen"];
const roomColor = (r: string) => { const i = ROOM_SLOTS.indexOf(r); return i >= 0 ? `var(--series-${i + 1})` : "var(--series-neutral)"; };
const byRoom = (a: string, b: string) => (ROOM_SLOTS.indexOf(a) + 99) % 99 - (ROOM_SLOTS.indexOf(b) + 99) % 99;

const axis = { fontSize: 12, fill: "var(--muted)" };
const tip = {
  contentStyle: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 12, boxShadow: "var(--shadow-lg)", fontSize: 13, padding: "8px 12px" },
  labelStyle: { color: "var(--fg)", fontWeight: 600, marginBottom: 4 }, itemStyle: { color: "var(--fg)", padding: 0 },
};
const TZ = "Asia/Kolkata";
const time = (s: string) => new Date(s).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const date = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: TZ });
const r1 = (x: number) => Math.round(x * 10) / 10;
const num = (r: Row, k: string) => Number(r[k]) || 0;

// ------------------------------------------------------------------ building blocks
function Panel({ title, sub, icon, children, className = "", aside }: {
  title: string; sub?: string; icon: IconName; children: React.ReactNode; className?: string; aside?: React.ReactNode;
}) {
  return (
    <section className={`card flex flex-col p-5 ${className}`}>
      <header className="mb-4 flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent"><Icon name={icon} size={17} /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
          {sub && <p className="mt-0.5 text-[13px] text-muted">{sub}</p>}
        </div>
        {aside}
      </header>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  );
}

function Legend({ items }: { items: { name: string; color: string; value?: string }[] }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted">
      {items.map((i) => (
        <li key={i.name} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: i.color }} />
          <span className="font-medium text-fg">{i.name}</span>{i.value && <span className="num">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="scroll-panel max-h-72 overflow-auto rounded-xl border border-line">
      <table className="data-table compact">
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j ? "num" : "font-medium"}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Empty({ text, icon = "chart" }: { text?: string; icon?: IconName }) {
  const { t } = useLang();
  return (
    <div className="grid h-56 place-items-center rounded-xl border border-dashed border-line bg-subtle/40 text-center">
      <div><span className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-panel text-faint ring-1 ring-line"><Icon name={icon} size={18} /></span>
        <p className="mt-2 text-sm text-muted">{text ?? t("emptyToday")}</p></div>
    </div>
  );
}

/** KPI card: icon chip, big number, hint, and an optional footer (sparkline / progress bar). */
function Kpi({ label, value, hint, icon, tone = "var(--accent)", loading, footer }: {
  label: string; value: React.ReactNode; hint?: React.ReactNode; icon: IconName; tone?: string; loading?: boolean; footer?: React.ReactNode;
}) {
  return (
    <div className="card group relative overflow-hidden p-5 transition-shadow duration-200 hover:shadow-md">
      <div className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full opacity-[0.07] blur-2xl" style={{ background: tone }} />
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 place-items-center rounded-lg" style={{ background: `color-mix(in srgb, ${tone} 14%, transparent)`, color: tone }}>
          <Icon name={icon} size={16} />
        </span>
        <span className="text-[13px] font-medium text-muted">{label}</span>
      </div>
      {loading ? <Skeleton className="mt-4 h-9 w-20" />
        : <div className="num mt-3 text-[32px] font-semibold leading-none tracking-tight">{value}</div>}
      {hint && <div className="mt-2 truncate text-xs text-muted">{hint}</div>}
      {footer && <div className="mt-3">{footer}</div>}
    </div>
  );
}

function Sparkline({ data }: { data: { t: string; v: number }[] }) {
  if (data.length < 2) return <div className="h-10" />;
  return (
    <div className="h-10" aria-hidden><ResponsiveContainer>
      <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
        <defs><linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} /><stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
        </linearGradient></defs>
        <Area dataKey="v" type="monotone" stroke="var(--accent)" strokeWidth={2} fill="url(#spark-fill)" isAnimationActive={false} dot={false} />
      </AreaChart>
    </ResponsiveContainer></div>
  );
}

function Meter({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-subtle" role="img" aria-label={`${pct}%`}>
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, pct)}%`, background: color }} />
    </div>
  );
}

function Chip({ children, tone }: { children: React.ReactNode; tone?: "bad" }) {
  return (
    <span className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium backdrop-blur ${
      tone === "bad" ? "border-bad/30 bg-bad/[0.07] text-bad" : "border-line bg-panel/70 text-muted"}`}>{children}</span>
  );
}

/** Minimal, safe Markdown: headings, bullets, numbered lists, **bold**, paragraphs. Never injected as HTML. */
function Md({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? <b key={i} className="font-semibold">{p.slice(2, -2)}</b> : <span key={i}>{p.replace(/\*([^*]+)\*/g, "$1")}</span>);
  const out: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[][] | null = null;                                  // Markdown table rows (| a | b |)
  const flushTable = () => {
    if (!table) return;
    const [head, ...body] = table;
    out.push(
      <div key={out.length} className="overflow-x-auto rounded-xl ring-1 ring-line">
        <table className="w-full text-[13px]">
          <thead className="bg-subtle text-left text-muted"><tr>{head.map((c, i) => <th key={i} className="px-3 py-2 font-medium">{inline(c)}</th>)}</tr></thead>
          <tbody>{body.map((r, i) => <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className={`px-3 py-2 ${j ? "num" : "font-medium"}`}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>
      </div>);
    table = null;
  };
  const flush = () => {
    flushTable();
    if (!list) return;
    const L = list.ordered ? "ol" : "ul";
    out.push(<L key={out.length} className={`ml-5 space-y-1.5 marker:text-faint ${list.ordered ? "list-decimal" : "list-disc"}`}>{list.items.map((x, i) => <li key={i}>{inline(x)}</li>)}</L>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;                 // the |---|---| separator line
      if (list) { const keep: string[][] | null = table; table = null; flush(); table = keep; }
      (table ??= []).push(line.trim().slice(1, -1).split("|").map((c) => c.trim()));
      continue;
    }
    flushTable();
    const b = line.match(/^\s*[-*•]\s+(.*)/), n = line.match(/^\s*\d+[.)]\s+(.*)/), h = line.match(/^(#{1,4})\s+(.*)/);
    if (b || n) {
      const ordered = !!n;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push((b ?? n)![1]);
      continue;
    }
    flush();
    if (h) out.push(<h3 key={out.length} className="mt-6 text-[15px] font-semibold tracking-tight first:mt-0">{inline(h[2])}</h3>);
    else if (line.trim()) out.push(<p key={out.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-2.5 text-sm leading-relaxed text-fg/90">{out}</div>;
}

/** The bullets under "## Key takeaways" in a report, for the insight card. */
function takeaways(md?: string) {
  if (!md) return [];
  const m = md.split(/^#{1,4}\s+/m).find((s) => /^(key takeaways|મુખ્ય)/i.test(s.trim()));
  return (m ?? "").split("\n").map((l) => l.match(/^\s*[-*•]\s+(.*)/)?.[1]).filter(Boolean).slice(0, 3) as string[];
}

// ------------------------------------------------------------------ page
export default function Dashboard() {
  const toast = useToast();
  const [list, setList] = useState<Meta[] | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [today, setToday] = useState<Today>(null);
  const [days, setDays] = useState<Record<string, Record<string, Room>>>({});
  const [pending, setPending] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [latest, setLatest] = useState<Report | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const [view, setView] = useState<"chart" | "table">("chart");
  const [now, setNow] = useState<number | null>(null);
  const [lang, setLangState] = useState<Lang>("en");
  useEffect(() => { try { if (localStorage.getItem("reports-lang") === "gu") setLangState("gu"); } catch { /* ignore */ } }, []);
  const setLang = (l: Lang) => { setLangState(l); try { localStorage.setItem("reports-lang", l); } catch { /* ignore */ } };
  const t = (k: Key) => STR[lang][k];

  const load = useCallback(async () => {
    const r = await fetch("/api/ai-reports", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setList(j.reports); setStatus(j.status); setToday(j.today); setDays(j.days ?? {}); setPending(j.pending);
    setSel((s) => s ?? j.reports?.[0]?.id ?? null);
  }, []);
  useEffect(() => {
    load(); setNow(Date.now());
    const a = setInterval(load, asked ? 5000 : 60000), n = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(a); clearInterval(n); };
  }, [load, asked]);

  const fetchReport = useCallback((id: string) => fetch(`/api/ai-reports?id=${id}`, { cache: "no-store" }).then((r) => r.ok ? r.json() as Promise<Report> : null), []);
  useEffect(() => { if (!sel) return; setRep(null); fetchReport(sel).then(setRep); }, [sel, fetchReport]);
  const latestOk = list?.find((m) => m.status === "ok");
  useEffect(() => { if (latestOk) fetchReport(latestOk.id).then(setLatest); }, [latestOk?.id, latestOk?.status, fetchReport]); // eslint-disable-line react-hooks/exhaustive-deps

  const openReport = (id: string) => {
    setSel(id);
    document.getElementById("report-reader")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  useEffect(() => {                                  // a newly finished on-demand report opens by itself
    if (!asked || !list?.length || now === null) return;
    const top = list[0];
    if (top.trigger === "manual" && new Date(top.created_at).getTime() > asked - 5000) {
      setAsked(null); toast("success", t("newReady")); openReport(top.id);
    } else if (now - asked > 180e3) { setAsked(null); toast("info", t("slow"), t("pcRunning")); }
  }, [list, asked, now, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = async (window: "30m" | "today") => {
    const r = await fetch("/api/ai-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ window }) });
    if (!r.ok) { toast("error", t("askFail")); return; }
    setAsked(Date.now()); toast("info", t("generating"), t("takes"));
  };

  // ---------------------------------------------------------------- derived numbers for today
  const rooms = useMemo(() => Object.keys(today?.rooms ?? {}).sort(byRoom), [today]);
  const d = useMemo(() => {
    const R = today?.rooms ?? {};
    const steps = new Map<string, Row>();
    let peakAt = "";
    let peakN = -1;
    for (const room of rooms) {
      for (const s of R[room].timeline_10min ?? []) {
        const row = steps.get(s.from) ?? { t: s.from };
        row[room] = s.avg_people; row[`${room} standing`] = s.standing_pct;
        steps.set(s.from, row);
        if ((s.peak_people ?? 0) > peakN) { peakN = s.peak_people ?? 0; peakAt = s.from; }
      }
    }
    const people = [...steps.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
    const total = people.map((r) => ({ t: String(r.t), v: r1(rooms.reduce((a, x) => a + num(r, x), 0)) }));
    const roomMix = rooms.map((room) => ({ room, ...Object.fromEntries(ACTS.map((k) => [k, R[room].activity_pct[k] ?? 0])) }));
    // whole-office figures, weighted by how many people each room had
    const W = rooms.reduce((a, r) => a + R[r].people_avg * R[r].samples, 0) || 1;
    const wavg = (f: (x: Room) => number) => r1(rooms.reduce((a, r) => a + f(R[r]) * R[r].people_avg * R[r].samples, 0) / W);
    const peak = rooms.reduce<{ n: number; room: string }>((a, r) => R[r].people_peak > a.n ? { n: R[r].people_peak, room: r } : a, { n: 0, room: "" });
    return {
      people, total, roomMix, peak, peakAt,
      latest: total.length ? total[total.length - 1].v : null,
      focus: wavg((x) => x.activity_pct["computer work"] ?? 0),
      standing: wavg((x) => x.posture_pct.standing ?? 0),
      hours: r1(Math.max(0, ...rooms.map((r) => R[r].minutes_observed)) / 60),
    };
  }, [today, rooms]);

  const dailyRooms = useMemo(() => [...new Set(Object.values(days).flatMap((R) => Object.keys(R)))].sort(byRoom), [days]);
  // every activity per day (whole office = rooms weighted by people seen, or one room); each day adds up to ~100%
  const [dayRoom, setDayRoom] = useState("all");
  const daily = useMemo(() => Object.entries(days).slice(-14).map(([day, R]) => {
    const rs = Object.keys(R).filter((r) => dayRoom === "all" || r === dayRoom);
    const W = rs.reduce((a, r) => a + R[r].people_avg * R[r].samples, 0) || 1;
    return {
      day: new Date(day + "T12:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
      seen: rs.length > 0,
      ...Object.fromEntries(ACTS.map((k) => [k, r1(rs.reduce((a, r) => a + (R[r].activity_pct[k] ?? 0) * R[r].people_avg * R[r].samples, 0) / W)])),
    };
  }).filter((x) => x.seen), [days, dayRoom]);
  const dailyActs = ACTS.filter((k) => daily.some((r) => num(r as unknown as Row, k) > 0));

  // room sensor (ESP32 + DHT11): the first room with a reading, and its 10-minute temperature line
  const envRoom = Object.keys(today?.env ?? {}).sort(byRoom)[0];
  const env = envRoom ? today!.env![envRoom] : undefined;
  const envLine = envRoom ? (today?.rooms[envRoom]?.timeline_10min ?? []).filter((s) => s.temp_c != null).map((s) => ({ t: s.from, v: s.temp_c! })) : [];

  // temperature and team work through today (same 10-minute steps), and work at each temperature over all days
  const tw = useMemo(() => !envRoom ? [] : (today?.rooms[envRoom]?.timeline_10min ?? []).filter((s) => s.temp_c != null)
    .map((s) => ({ t: s.from, temp: s.temp_c!, hum: s.humidity ?? null, cw: Object.keys(s.activity_pct ?? {}).length ? s.activity_pct!["computer work"] ?? 0 : null })), [today, envRoom]);
  const tempRoom = envRoom ?? Object.values(days).flatMap((R) => Object.keys(R).filter((r) => R[r].by_temp))[0];
  const byTemp = useMemo(() => {
    if (!tempRoom) return { rows: [] as Row[], minutes: 0, nDays: 0 };
    const acc = new Map<number, { obs: number; cw: number; talk: number; stand: number; minutes: number; people: number }>();
    let nDays = 0;
    for (const R of Object.values(days)) {
      const bt = R[tempRoom]?.by_temp;
      if (!bt) continue;
      nDays++;
      for (const [T, b] of Object.entries(bt)) {
        const a = acc.get(Number(T)) ?? { obs: 0, cw: 0, talk: 0, stand: 0, minutes: 0, people: 0 };
        a.obs += b.obs; a.cw += b.computer_work_pct * b.obs; a.talk += b.conversation_pct * b.obs; a.stand += b.standing_pct * b.obs;
        a.minutes += b.minutes; a.people += b.people_avg * b.minutes;
        acc.set(Number(T), a);
      }
    }
    const rows = [...acc.entries()].sort((x, y) => x[0] - y[0]).map(([T, a]) => ({
      T: `${T} °C`, cw: r1(a.cw / (a.obs || 1)), talk: r1(a.talk / (a.obs || 1)), stand: r1(a.stand / (a.obs || 1)),
      minutes: a.minutes, people: r1(a.people / (a.minutes || 1)) }));
    return { rows, minutes: rows.reduce((s, r) => s + r.minutes, 0), nDays };
  }, [days, tempRoom]);
  const comfortPct = tw.length ? Math.round(100 * tw.filter((s) => s.temp >= 23 && s.temp <= 26).length / tw.length) : null;

  const online = !!status && now !== null && now - new Date(status.at).getTime() < 3 * 60e3;
  const hasToday = rooms.length > 0;
  const loading = list === null;
  const actsPresent = ACTS.filter((k) => d.roomMix.some((r) => num(r as Row, k) > 0));
  const hour = now === null ? null : Number(new Date(now).toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: TZ }));
  const greet = hour === null ? "" : hour < 12 ? t("gm") : hour < 17 ? t("ga") : t("ge");
  const longDate = now === null ? "" : new Date(now).toLocaleDateString(lang === "gu" ? "gu-IN" : "en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: TZ });
  const latestTxt = latest ? (lang === "gu" && latest.gu ? latest.gu : latest) : null;
  const tk = takeaways(latestTxt?.markdown);

  return (
    <LangCtx.Provider value={lang}>
    <div className="space-y-6" lang={lang}>
      {/* ------------------------------------------------ hero */}
      <header className="card relative overflow-hidden px-6 py-6 sm:px-8">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_20rem_at_0%_0%,color-mix(in_srgb,var(--accent)_10%,transparent),transparent)]" />
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-x-8 gap-y-5">
          <div className="min-w-0 max-w-2xl">
            <p className="text-[13px] font-medium text-accent" suppressHydrationWarning>{greet}{greet && longDate ? " · " : ""}{longDate}</p>
            <h1 className="mt-1 text-[28px] font-semibold leading-tight tracking-tight">{t("dash")}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">{t("desc")}</p>
          </div>
          <div className="flex flex-col items-end gap-3">
            <Segmented label={t("lang")} value={lang} onChange={setLang} options={[{ value: "en", label: "English" }, { value: "gu", label: "ગુજરાતી" }]} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" size="sm" icon="calendar" disabled={!!asked} onClick={() => generate("today")}>{t("reportToday")}</Button>
              <Button size="sm" icon="spark" loading={!!asked} onClick={() => generate("30m")}>{t("generate")}</Button>
            </div>
          </div>
        </div>
        <div className="relative mt-5 flex flex-wrap items-center gap-2">
          {status === null && loading ? <Skeleton className="h-7 w-64 rounded-full" /> : <>
            <Chip tone={online ? undefined : "bad"}>
              <StatusDot tone={online ? "good" : "bad"} pulse={online} />
              {online ? `${t("live")} · ${status!.rooms_now.length ? [...new Set(status!.rooms_now.map((r) => r.replace(/\s*\(view \d+\)$/, "")))].join(", ") : t("noAiCam")}` : t("offline")}
            </Chip>
            {online && <Chip><Icon name="clock" size={13} />{t("next")} {status!.next_report}</Chip>}
            {today && <Chip><Icon name="refresh" size={13} />{t("updated")} {time(today.at)}</Chip>}
            {hasToday && <Chip><Icon name="eye" size={13} />{t("observed")} {d.hours} h{rooms.length > 1 ? ` · ${rooms.length} ${t("rooms")}` : ""}</Chip>}
            {pending > 0 && <Chip><Spinner size={11} />{pending} {t("waiting")}</Chip>}
          </>}
        </div>
      </header>

      {/* ------------------------------------------------ KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={t("peopleInView")} icon="users" loading={loading} value={d.latest ?? "—"} hint={t("last10")}
          footer={<Sparkline data={d.total} />} />
        <Kpi label={t("peakToday")} icon="peak" tone="var(--series-2)" loading={loading} value={hasToday ? d.peak.n : "—"}
          hint={hasToday ? `${d.peak.room}${d.peakAt ? ` · ${d.peakAt}` : ""}` : t("noData")} />
        <Kpi label={t("computerWork")} icon="activity" tone="var(--series-1)" loading={loading} value={hasToday ? `${d.focus}%` : "—"}
          hint={hasToday ? `${t("standing")} ${d.standing}% · ${t("shareSeen")}` : t("shareSeen")}
          footer={hasToday ? <Meter pct={d.focus} color="var(--series-1)" /> : undefined} />
        <Kpi label={t("roomTemp")} icon="thermo" tone="var(--series-4)" loading={loading} value={env ? `${env.now.temp_c} °C` : "—"}
          hint={env ? `${env.now.humidity != null ? `${t("humidity")} ${env.now.humidity}% · ` : ""}${envRoom} · ${env.now.at}` : t("noSensor")}
          footer={envLine.length > 1 ? <Sparkline data={envLine} /> : undefined} />
      </div>

      {/* ------------------------------------------------ people + latest insight */}
      <div className="grid gap-5 xl:grid-cols-12">
        <Panel title={t("p1t")} sub={t("p1s")} icon="users" className="xl:col-span-8"
          aside={<Segmented label={t("showAs")} value={view} onChange={setView} options={[{ value: "chart", label: t("charts") }, { value: "table", label: t("tables") }]} />}>
          {loading ? <Skeleton className="h-64 w-full" /> : !hasToday ? <Empty icon="users" /> : view === "table"
            ? <Table head={[t("time"), ...rooms]} rows={d.people.map((r) => [String(r.t), ...rooms.map((x) => r[x] ?? "—")])} />
            : <>
              <div className="h-64"><ResponsiveContainer>
                <AreaChart data={d.people} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                  <defs>{rooms.map((r, i) => (
                    <linearGradient key={r} id={`room-fill-${i}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={roomColor(r)} stopOpacity={0.3} /><stop offset="100%" stopColor={roomColor(r)} stopOpacity={0.02} />
                    </linearGradient>))}</defs>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis tick={axis} allowDecimals={false} tickLine={false} axisLine={false} width={40} />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }} />
                  {rooms.map((r, i) => <Area key={r} dataKey={r} name={r} type="monotone" stroke={roomColor(r)} strokeWidth={2} fill={`url(#room-fill-${i})`}
                    dot={false} activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} connectNulls />)}
                </AreaChart>
              </ResponsiveContainer></div>
              <Legend items={rooms.map((r) => ({ name: r, color: roomColor(r), value: `${t("avg")} ${today!.rooms[r].people_avg} · ${t("peak")} ${today!.rooms[r].people_peak}` }))} />
            </>}
        </Panel>

        <section className="card relative flex flex-col overflow-hidden p-5 xl:col-span-4">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-accent via-[var(--series-3)] to-[var(--series-2)]" />
          <header className="mb-4 flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-accent text-accent-fg shadow-sm"><Icon name="spark" size={17} /></span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-tight">{t("latest")}</h2>
              {latestOk && <p className="text-[12px] text-muted">{date(latestOk.from)} · {time(latestOk.from)}–{time(latestOk.to)}</p>}
            </div>
          </header>
          {loading || (latestOk && !latest) ? <div className="space-y-2.5"><Skeleton className="h-5 w-4/5" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-2/3" /></div>
            : !latestTxt ? <p className="text-sm text-muted">{t("noInsight")}</p>
            : <div className="flex flex-1 flex-col">
              <p className="text-base font-semibold leading-snug">{latestTxt.title}</p>
              {latestTxt.summary && <p className="mt-1.5 text-sm leading-relaxed text-muted">{latestTxt.summary}</p>}
              {tk.length > 0 && <>
                <p className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-faint">{t("takeaways")}</p>
                <ul className="mt-2 space-y-2">
                  {tk.map((x, i) => (
                    <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed">
                      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                      <span>{x.replace(/\*\*/g, "")}</span>
                    </li>))}
                </ul>
              </>}
              <div className="mt-auto pt-4">
                <Button variant="outline" size="sm" icon="file" onClick={() => openReport(latest!.id)}>{t("readFull")}</Button>
              </div>
            </div>}
        </section>
      </div>

      {/* ------------------------------------------------ activity */}
      <div className="flex items-end justify-between gap-3 pt-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t("todaySection")}</h2>
          {today && <p className="text-[13px] text-muted">{date(today.at)} · {t("updated")} {time(today.at)}</p>}
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title={t("p2t")} sub={t("p2s")} icon="layers">
          {loading ? <Skeleton className="h-48 w-full" /> : !hasToday ? <Empty /> : view === "table"
            ? <Table head={[t("room"), ...actsPresent.map((k) => actName(lang, k))]} rows={d.roomMix.map((r) => [r.room, ...actsPresent.map((k) => `${(r as Row)[k]}%`)])} />
            : <div className="space-y-4">
              {d.roomMix.map((r) => (
                <div key={r.room}>
                  <div className="mb-1.5 flex items-baseline justify-between text-sm">
                    <span className="font-medium">{r.room}</span>
                    <span className="num text-xs text-muted">{actName(lang, "computer work")} {num(r as Row, "computer work")}%</span>
                  </div>
                  <div className="flex h-7 overflow-hidden rounded-lg bg-subtle" role="img"
                    aria-label={actsPresent.map((k) => `${k} ${(r as Row)[k]}%`).join(", ")}>
                    {actsPresent.filter((k) => num(r as Row, k) > 0).map((k) => (
                      <span key={k} title={`${actName(lang, k)}: ${(r as Row)[k]}%`} style={{ width: `${(r as Row)[k]}%`, background: ACT_COLOR[k] }}
                        className="grid h-full place-items-center border-r-2 border-[var(--panel)] text-[11px] font-semibold text-white last:border-r-0">
                        {num(r as Row, k) >= 12 ? `${Math.round(num(r as Row, k))}%` : ""}
                      </span>))}
                  </div>
                </div>))}
              <Legend items={actsPresent.map((k) => ({ name: actName(lang, k), color: ACT_COLOR[k] }))} />
            </div>}
        </Panel>

        <Panel title={t("p4t")} sub={t("p4s")} icon="user">
          {loading ? <Skeleton className="h-56 w-full" /> : !hasToday ? <Empty /> : view === "table"
            ? <Table head={[t("time"), ...rooms]} rows={d.people.map((r) => [String(r.t), ...rooms.map((x) => r[`${x} standing`] != null ? `${r[`${x} standing`]}%` : "—")])} />
            : <>
              <div className="h-56"><ResponsiveContainer>
                <LineChart data={d.people} margin={{ top: 8, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={52} unit="%" allowDecimals={false}
                    domain={[0, (max: number) => Math.min(100, Math.max(10, Math.ceil(max / 10) * 10))]} />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }} formatter={(v) => `${v}%`} />
                  {rooms.map((r) => <Line key={r} dataKey={`${r} standing`} name={r} type="monotone" stroke={roomColor(r)} strokeWidth={2} dot={false}
                    activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} connectNulls />)}
                </LineChart>
              </ResponsiveContainer></div>
              <Legend items={rooms.map((r) => ({ name: r, color: roomColor(r), value: `${today!.rooms[r].posture_pct.standing ?? 0}% ${t("todaySuffix")}` }))} />
            </>}
        </Panel>

        <Panel title={t("p5t")} sub={t("p5s")} icon="chart" className="xl:col-span-2"
          aside={dailyRooms.length > 1 ? <Segmented label={t("room")} value={dayRoom} onChange={setDayRoom}
            options={[{ value: "all", label: t("allRooms") }, ...dailyRooms.map((r) => ({ value: r, label: r }))]} /> : undefined}>
          {loading ? <Skeleton className="h-64 w-full" /> : daily.length === 0 ? <Empty text={t("buildsUp")} icon="calendar" /> : view === "table"
            ? <Table head={[t("day"), ...dailyActs.map((k) => actName(lang, k))]}
                rows={daily.map((r) => [r.day, ...dailyActs.map((k) => `${num(r as unknown as Row, k)}%`)])} />
            : <>
              <div className="h-64"><ResponsiveContainer>
                <BarChart data={daily} margin={{ top: 8, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="day" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={52} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} allowDataOverflow unit="%" />
                  <Tooltip {...tip} cursor={{ fill: "var(--subtle)" }} formatter={(v, n) => [`${v}%`, actName(lang, String(n))]} itemSorter={(x) => -Number(x.value)} />
                  {dailyActs.map((k, i) => <Bar key={k} dataKey={k} name={k} stackId="acts" fill={ACT_COLOR[k]} stroke="var(--panel)" strokeWidth={1}
                    radius={i === dailyActs.length - 1 ? [4, 4, 0, 0] : 0} maxBarSize={44} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer></div>
              <Legend items={dailyActs.map((k) => ({ name: actName(lang, k), color: ACT_COLOR[k],
                value: `${r1(daily.reduce((a, r) => a + num(r as unknown as Row, k), 0) / daily.length)}% ${t("avgShort")}` }))} />
            </>}
        </Panel>
      </div>

      {/* ------------------------------------------------ temperature and work (room sensor) */}
      <div className="flex items-end justify-between gap-3 pt-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t("tempSection")}</h2>
          <p className="text-[13px] text-muted">{t("tempSectionSub")}{tempRoom ? ` · ${tempRoom}` : ""}</p>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-5">
        <Panel title={t("twTitle")} sub={t("twSub")} icon="thermo" className="xl:col-span-3">
          {loading ? <Skeleton className="h-72 w-full" /> : tw.length === 0 ? <Empty text={t("noTemp")} icon="thermo" /> : view === "table"
            ? <Table head={[t("time"), t("tempLbl"), t("humidity"), t("cwLbl")]}
                rows={tw.map((s) => [s.t, `${s.temp} °C`, s.hum != null ? `${s.hum}%` : "—", s.cw != null ? `${s.cw}%` : "—"])} />
            : <>
              {env && <div className="mb-4 flex flex-wrap gap-2">
                <Chip>{t("nowLbl")} <b className="num font-semibold text-ink">{env.now.temp_c} °C</b></Chip>
                <Chip>{t("range")} <b className="num font-semibold text-ink">{env.temp_c_min}–{env.temp_c_max} °C</b></Chip>
                {env.humidity_avg != null && <Chip>{t("humidity")} <b className="num font-semibold text-ink">{env.humidity_avg}%</b></Chip>}
                {comfortPct != null && <Chip>{t("comfortable")} <b className="num font-semibold text-ink">{comfortPct}%</b></Chip>}
              </div>}
              <div className="h-72"><ResponsiveContainer>
                <ComposedChart data={tw} margin={{ top: 8, right: 0, bottom: 0, left: -4 }}>
                  <defs><linearGradient id="temp-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--series-4)" stopOpacity={0.22} /><stop offset="100%" stopColor="var(--series-4)" stopOpacity={0} />
                  </linearGradient></defs>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis yAxisId="w" tick={{ ...axis, fill: "var(--series-1)" }} tickLine={false} axisLine={false} width={52} unit="%"
                    domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} />
                  {/* fixed comfortable-to-hot scale, so a 1-degree change does not look like a big swing */}
                  <YAxis yAxisId="t" orientation="right" tick={{ ...axis, fill: "var(--series-4)" }} tickLine={false} axisLine={false} width={44} unit="°"
                    allowDecimals={false} ticks={[18, 22, 26, 30, 34]}
                    domain={[(m: number) => Math.min(18, Math.floor(m)), (m: number) => Math.max(34, Math.ceil(m))]} />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }}
                    formatter={(v, n, p) => n === "temp"
                      ? [`${v} °C${p.payload.hum != null ? ` · ${t("humidity")} ${p.payload.hum}%` : ""}`, t("tempLbl")]
                      : [v == null ? "—" : `${v}%`, t("cwLbl")]} />
                  <Area yAxisId="t" dataKey="temp" type="monotone" stroke="var(--series-4)" strokeWidth={2} fill="url(#temp-fill)" dot={false}
                    activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} />
                  <Line yAxisId="w" dataKey="cw" type="monotone" stroke="var(--series-1)" strokeWidth={2} dot={false}
                    activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer></div>
              <Legend items={[{ name: `${t("cwLbl")} (%, ${t("leftAxis")})`, color: "var(--series-1)" },
                { name: `${t("tempLbl")} (°C, ${t("rightAxis")})`, color: "var(--series-4)" }]} />
            </>}
        </Panel>

        <Panel title={t("btTitle")} sub={t("btSub")} icon="chart" className="xl:col-span-2">
          {loading ? <Skeleton className="h-72 w-full" /> : byTemp.rows.length === 0 ? <Empty text={t("noTemp")} icon="thermo" /> : view === "table"
            ? <Table head={[t("tempLbl"), t("cwLbl"), actName(lang, "conversation"), t("standing"), t("minutesLbl")]}
                rows={byTemp.rows.map((r) => [String(r.T), `${r.cw}%`, `${r.talk}%`, `${r.stand}%`, String(r.minutes)])} />
            : <>
              <div className="h-64"><ResponsiveContainer>
                <BarChart data={byTemp.rows} margin={{ top: 8, right: 8, bottom: 0, left: -4 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="T" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={52} unit="%" domain={[0, 100]} />
                  <Tooltip {...tip} cursor={{ fill: "var(--subtle)" }} content={({ active, payload }) => {
                    const r = active && payload?.[0]?.payload as Row | undefined;
                    if (!r) return null;
                    return (
                      <div style={tip.contentStyle}>
                        <p className="mb-1 font-semibold">{r.T}</p>
                        <p>{t("cwLbl")}: <b className="num">{r.cw}%</b></p>
                        <p className="text-muted">{actName(lang, "conversation")} {r.talk}% · {t("standing")} {r.stand}%</p>
                        <p className="text-muted">{t("avgPeople")} {r.people} · {r.minutes} {t("minutesLbl")}</p>
                      </div>);
                  }} />
                  <Bar dataKey="cw" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false}>
                    {byTemp.rows.map((r) => <Cell key={String(r.T)} fill="var(--series-1)" fillOpacity={num(r, "minutes") < 30 ? 0.35 : 1} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer></div>
              <p className="mt-3 text-[12px] leading-relaxed text-muted">
                {t("basedOn")} <b className="num text-ink">{r1(byTemp.minutes / 60)} h</b> {t("over")} <b className="num text-ink">{byTemp.nDays}</b> {t(byTemp.nDays === 1 ? "dayLbl" : "daysLbl")}. {t("tempCaution")}
              </p>
            </>}
        </Panel>
      </div>

      <AskAI />

      {/* ------------------------------------------------ reports */}
      <div id="report-reader" className="grid scroll-mt-6 gap-5 lg:grid-cols-[340px_1fr]">
        <aside className="card flex max-h-[85vh] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <h2 className="text-[15px] font-semibold tracking-tight">{t("archive")}</h2>
            {list && <span className="num rounded-md bg-subtle px-1.5 py-0.5 text-xs font-medium text-muted ring-1 ring-line ring-inset">{list.length}</span>}
          </div>
          <div className="scroll-panel flex-1 space-y-1 overflow-y-auto p-2">
            {loading ? [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)
              : list!.length === 0 ? <p className="px-3 py-8 text-sm text-muted">{t("noReports")}</p>
              : list!.map((m) => {
                const on = sel === m.id;
                return (
                  <button key={m.id} type="button" onClick={() => setSel(m.id)} aria-current={on ? "true" : undefined}
                    className={`flex w-full gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${on ? "bg-accent/10 ring-1 ring-accent/30" : "hover:bg-subtle"}`}>
                    <span className={`num mt-0.5 w-12 shrink-0 rounded-lg py-1 text-center text-[11px] font-semibold ${on ? "bg-accent text-accent-fg" : "bg-subtle text-muted"}`}>{time(m.from)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium leading-snug">{(lang === "gu" && m.title_gu) || m.title}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                        {date(m.from)} · {time(m.from)}–{time(m.to)}
                        {m.trigger === "manual" && <span className="rounded bg-subtle px-1 ring-1 ring-line">{t("onDemand")}</span>}
                        {m.status !== "ok" && <span className="rounded bg-warn/10 px-1 text-warn">{m.status === "no_data" ? t("noDataTag") : t("failed")}</span>}
                      </span>
                    </span>
                  </button>);
              })}
          </div>
        </aside>

        <div className="card min-h-[300px] px-6 py-6 sm:px-8">
          {!sel ? <p className="text-sm text-muted">{t("select")}</p>
            : !rep ? <div className="space-y-3"><Skeleton className="h-4 w-48" /><Skeleton className="h-7 w-3/4" /><Skeleton className="h-4 w-full" /><Skeleton className="h-32 w-full" /></div>
            : <ReportView rep={rep} view={view} onReload={() => fetchReport(rep.id).then((x) => x && setRep(x))} />}
        </div>
      </div>
    </div>
    </LangCtx.Provider>
  );
}

export function ReportView({ rep, view, onReload }: { rep: Report; view: "chart" | "table"; onReload: () => void }) {
  const { lang, t } = useLang();
  const asked = useRef<string | null>(null);
  const needGu = lang === "gu" && rep.status === "ok" && !rep.gu;
  useEffect(() => {                                // first time a report is opened in Gujarati: ask the PC to translate it
    if (!needGu) return;
    if (asked.current !== rep.id) {
      asked.current = rep.id;
      fetch("/api/ai-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ translate: rep.id }) });
    }
    const i = setInterval(onReload, 5000);
    return () => clearInterval(i);
  }, [needGu, rep.id, onReload]);
  const txt = lang === "gu" && rep.gu ? rep.gu : rep;
  const rooms = Object.keys(rep.stats ?? {}).sort(byRoom);
  const steps = useMemo(() => {
    const m = new Map<string, Row>();
    for (const r of rooms) for (const s of rep.stats![r].timeline_10min ?? []) {
      const row = m.get(s.from) ?? { t: s.from }; row[r] = s.avg_people; m.set(s.from, row);
    }
    return [...m.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
  }, [rep, rooms]);
  return (
    <article className="fade-up space-y-6">
      <header className="space-y-2 border-b border-line pb-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="inline-flex items-center gap-1"><Icon name="calendar" size={12} />{date(rep.from)} · {time(rep.from)}–{time(rep.to)} IST</span>
          <span className="rounded-full bg-subtle px-2 py-0.5 ring-1 ring-line">{rep.trigger === "manual" ? t("genDemand") : t("automatic")}</span>
        </div>
        <h2 className="text-xl font-semibold leading-snug tracking-tight">{txt.title}</h2>
        {txt.summary && <p className="text-[15px] leading-relaxed text-muted">{txt.summary}</p>}
        {needGu && <p className="flex items-center gap-2 text-xs text-muted"><Spinner size={11} />{t("translating")}</p>}
      </header>

      {rooms.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {rooms.map((room) => {
            const s = rep.stats![room];
            return (
              <div key={room} className="rounded-2xl border border-line bg-subtle/30 px-4 py-4">
                <p className="flex items-center gap-2 text-sm font-semibold"><span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: roomColor(room) }} />{room}</p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  {[[t("avgPeople"), s.people_avg], [t("peak"), s.people_peak], [t("occupied"), `${s.room_occupied_pct}%`]].map(([k, v]) => (
                    <div key={k as string} className="rounded-xl bg-panel py-2 ring-1 ring-line"><div className="num text-lg font-semibold">{v}</div><div className="text-[11px] text-muted">{k}</div></div>
                  ))}
                </div>
                <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-subtle" role="img"
                  aria-label={Object.entries(s.activity_pct).map(([k, v]) => `${k} ${v}%`).join(", ")}>
                  {ACTS.filter((k) => s.activity_pct[k]).map((k) => (
                    <span key={k} title={`${actName(lang, k)}: ${s.activity_pct[k]}%`} style={{ width: `${s.activity_pct[k]}%`, background: ACT_COLOR[k] }} className="h-full border-r-2 border-[var(--panel)] last:border-r-0" />
                  ))}
                </div>
                <ul className="mt-2.5 space-y-1 text-xs">
                  {ACTS.filter((k) => s.activity_pct[k]).map((k) => (
                    <li key={k} className="flex items-center gap-2"><span className="h-2 w-2 rounded-[3px]" style={{ background: ACT_COLOR[k] }} />
                      <span className="flex-1">{actName(lang, k)}</span><span className="num text-muted">{s.activity_pct[k]}%</span></li>
                  ))}
                </ul>
                <p className="mt-2.5 text-[11px] text-muted">{s.minutes_observed} {t("minObserved")} · {t("standing")} {s.posture_pct.standing ?? 0}%</p>
              </div>
            );
          })}
        </div>
      )}

      {steps.length > 1 && (view === "table"
        ? <Table head={[t("time"), ...rooms]} rows={steps.map((r) => [String(r.t), ...rooms.map((x) => r[x] ?? "—")])} />
        : <div>
          <p className="mb-2 text-xs font-medium text-muted">{t("peopleDuring")}</p>
          <div className="h-40"><ResponsiveContainer>
            <BarChart data={steps} margin={{ top: 6, right: 4, bottom: 0, left: -20 }} barGap={2}>
              <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
              <YAxis tick={axis} allowDecimals={false} tickLine={false} axisLine={false} width={40} />
              <Tooltip {...tip} cursor={{ fill: "var(--subtle)" }} />
              {rooms.map((r) => <Bar key={r} dataKey={r} name={r} fill={roomColor(r)} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />)}
            </BarChart>
          </ResponsiveContainer></div>
        </div>)}

      {txt.markdown ? <div className="max-w-3xl"><Md text={txt.markdown} /></div> : rep.status !== "ok" && <p className="text-sm text-muted">{txt.summary}</p>}
      <footer className="flex gap-2 rounded-xl bg-subtle/60 px-4 py-3 text-[12px] leading-relaxed text-muted">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        <span>{t("writtenBy")} {rep.model ?? "AI"} {t("fromEst")}{rep.cost_usd != null ? ` · ${t("cost")} $${rep.cost_usd.toFixed(3)}` : ""}. {t("caution")}</span>
      </footer>
    </article>
  );
}

// ------------------------------------------------------------------ Ask the AI about the camera data
type QA = { id: string; question: string; asked_at: string; answered_at?: string; status: "ok" | "failed"; answer: string; per_person?: boolean; cost_usd?: number | null };

/** One question and its answer, compact: long answers show a short preview with "Show more". */
function Exchange({ x }: { x: QA }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const long = x.answer.length > 260;
  return (
    <li className="rounded-xl border border-line bg-panel px-3.5 py-3">
      <div className="flex items-start gap-2">
        <p className="flex-1 text-[13px] font-medium leading-snug">{x.question}</p>
        <span className="shrink-0 text-[11px] text-faint">{time(x.asked_at)}</span>
      </div>
      <div className={`relative mt-2 text-[13px] [&_h3]:mt-2 [&_h3]:text-[13px] [&_p]:text-[13px] [&_li]:text-[13px] [&>div]:space-y-1.5 ${
        long && !open ? "max-h-[5.2rem] overflow-hidden" : ""}`}>
        {x.status === "ok" ? <Md text={x.answer} /> : <p className="text-muted">{x.answer}</p>}
        {long && !open && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--panel)] to-transparent" />}
      </div>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-xs font-medium text-accent hover:underline">
          {open ? t("less") : t("more")}
        </button>)}
    </li>
  );
}

function AskAI() {
  const toast = useToast();
  const { lang, t } = useLang();
  const [qa, setQa] = useState<QA[] | null>(null);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [waiting, setWaiting] = useState<{ id: string; question: string; since: number } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/ai-ask", { cache: "no-store" });
    if (r.ok) setQa((await r.json()).qa ?? []);
  }, []);
  useEffect(() => {
    load();
    const i = setInterval(load, waiting ? 3000 : 60000);
    return () => clearInterval(i);
  }, [load, waiting]);
  useEffect(() => {
    if (!waiting) return;
    if (qa?.some((x) => x.id === waiting.id)) setWaiting(null);
    else if (Date.now() - waiting.since > 150e3) { setWaiting(null); toast("info", t("noAnswer"), t("tryAgain")); }
  }, [qa, waiting, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = async (text: string) => {
    const question = text.trim();
    if (question.length < 3 || waiting) return;
    const r = await fetch("/api/ai-ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question, lang }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast("error", j.error ?? t("sendFail")); return; }
    setWaiting({ id: j.id, question, since: Date.now() }); setQ("");
  };

  const shown = (qa ?? []).slice(0, all ? 12 : 2);
  return (
    <section className="card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-fg"><Icon name="spark" size={15} /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-tight tracking-tight">{t("ask")}</h2>
          <p className="truncate text-xs text-muted">{t("askDesc")}</p>
        </div>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }}
        className="mt-3 flex items-center gap-1.5 rounded-xl border border-line-strong bg-panel p-1 transition focus-within:border-accent focus-within:ring-4 focus-within:ring-[var(--ring)]">
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} disabled={!!waiting}
          placeholder={t("askPh")} aria-label={t("ask")}
          className="h-8 min-w-0 flex-1 bg-transparent px-2.5 text-sm outline-none placeholder:text-faint" />
        <Button type="submit" size="sm" icon="arrowRight" loading={!!waiting} disabled={q.trim().length < 3}>{t("askBtn")}</Button>
      </form>
      <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
        {EXAMPLES[lang].slice(0, 3).map((e) => (
          <button key={e} type="button" disabled={!!waiting} onClick={() => ask(e)}
            className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] text-muted transition hover:border-accent/40 hover:text-fg disabled:opacity-50">{e}</button>
        ))}
      </div>

      <ul className="mt-2 space-y-2">
        {waiting && (
          <li className="rounded-xl border border-line px-3.5 py-3">
            <p className="text-[13px] font-medium">{waiting.question}</p>
            <p className="mt-1.5 flex items-center gap-2 text-xs text-muted"><Spinner size={12} />{t("analysingData")}</p>
          </li>)}
        {qa === null ? <li><Skeleton className="h-16 w-full" /></li>
          : qa.length === 0 && !waiting ? <li className="py-2 text-xs text-muted">{t("noQ")}</li>
          : shown.map((x) => <Exchange key={x.id} x={x} />)}
      </ul>
      {(qa?.length ?? 0) > 2 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-xs font-medium text-muted hover:text-fg">
          {all ? t("less") : `${t("earlier")} (${Math.min(qa!.length, 12) - 2})`}
        </button>)}
    </section>
  );
}
