"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button from "@/components/ui/Button";
import Icon, { type IconName } from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import Stat from "@/components/ui/Stat";
import Segmented from "@/components/ui/Segmented";
import { useToast } from "@/components/ui/Toast";

// ------------------------------------------------------------------ data shapes (written by pcedge/ai_reports.py)
type Step = { from: string; avg_people: number; peak_people?: number; standing_pct: number; main_activity: string; activity_pct?: Record<string, number> };
type Room = { minutes_observed: number; samples: number; people_avg: number; people_peak: number; room_occupied_pct: number;
  posture_pct: Record<string, number>; activity_pct: Record<string, number>; objects_avg?: Record<string, number>; timeline_10min?: Step[] };
type Meta = { id: string; created_at: string; trigger: "schedule" | "manual"; kind: string; from: string; to: string;
  status: "ok" | "failed" | "no_data"; title: string; summary: string; rooms: string[]; model?: string; cost_usd?: number | null };
type Report = Meta & { markdown: string; stats?: Record<string, Room> };
type Status = { at: string; model: string; rooms_now: string[]; next_report: string } | null;
type Today = { date: string; at: string; rooms: Record<string, Room> } | null;

// ------------------------------------------------------------------ colour: follows the entity, fixed order (validated palette in globals.css)
const ACTS = ["computer work", "phone", "conversation", "eating / drinking", "reading / writing", "no task detected"] as const;
const ACT_COLOR: Record<string, string> = {
  "computer work": "var(--series-1)", phone: "var(--series-2)", conversation: "var(--series-3)",
  "eating / drinking": "var(--series-4)", "reading / writing": "var(--series-5)", "no task detected": "var(--series-neutral)",
};
const ROOM_SLOTS = ["Development", "Operation", "Work desks", "Conference", "Main entry"];
const roomColor = (r: string) => { const i = ROOM_SLOTS.indexOf(r); return i >= 0 ? `var(--series-${i + 1})` : "var(--series-neutral)"; };

const axis = { fontSize: 12, fill: "var(--muted)" };
const tip = {
  contentStyle: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 10, boxShadow: "var(--shadow-md)", fontSize: 13 },
  labelStyle: { color: "var(--fg)", fontWeight: 600, marginBottom: 4 }, itemStyle: { color: "var(--fg)", padding: 0 },
};
const time = (s: string) => new Date(s).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const date = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const r1 = (x: number) => Math.round(x * 10) / 10;

// ------------------------------------------------------------------ small building blocks
function Panel({ title, sub, icon, children, className = "" }: { title: string; sub?: string; icon: IconName; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card px-5 pb-4 pt-4 ${className}`}>
      <div className="mb-3 flex items-start gap-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-subtle text-muted"><Icon name={icon} size={16} /></span>
        <div className="min-w-0"><h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>{sub && <p className="text-[13px] text-muted">{sub}</p>}</div>
      </div>
      {children}
    </section>
  );
}

function Legend({ items }: { items: { name: string; color: string; value?: string }[] }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
      {items.map((i) => (
        <li key={i.name} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />
          <span className="text-fg">{i.name}</span>{i.value && <span className="tabular-nums">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="max-h-72 overflow-auto rounded-lg border border-line">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-subtle text-muted"><tr>{head.map((h) => <th key={h} className="px-2.5 py-1.5 text-left font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${j ? "tabular-nums" : ""}`}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const Empty = ({ text = "No camera data yet today." }: { text?: string }) => <div className="grid h-56 place-items-center text-sm text-muted">{text}</div>;

/** Minimal, safe Markdown: headings, bullets, numbered lists, **bold**, paragraphs. Never injected as HTML. */
function Md({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p.replace(/\*([^*]+)\*/g, "$1")}</span>);
  const out: React.ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const L = list.ordered ? "ol" : "ul";
    out.push(<L key={out.length} className={`ml-5 space-y-1 ${list.ordered ? "list-decimal" : "list-disc"}`}>{list.items.map((x, i) => <li key={i}>{inline(x)}</li>)}</L>);
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const b = line.match(/^\s*[-*•]\s+(.*)/), n = line.match(/^\s*\d+[.)]\s+(.*)/), h = line.match(/^(#{1,4})\s+(.*)/);
    if (b || n) {
      const ordered = !!n;
      if (!list || list.ordered !== ordered) { flush(); list = { ordered, items: [] }; }
      list.items.push((b ?? n)![1]);
      continue;
    }
    flush();
    if (h) out.push(<h3 key={out.length} className="mt-5 text-[15px] font-semibold first:mt-0">{inline(h[2])}</h3>);
    else if (line.trim()) out.push(<p key={out.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-2.5 text-sm leading-relaxed">{out}</div>;
}

// ------------------------------------------------------------------ page
export default function ReportsPage() {
  const toast = useToast();
  const [list, setList] = useState<Meta[] | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [today, setToday] = useState<Today>(null);
  const [days, setDays] = useState<Record<string, Record<string, Room>>>({});
  const [pending, setPending] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const [view, setView] = useState<"chart" | "table">("chart");
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const r = await fetch("/api/ai-reports", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setList(j.reports); setStatus(j.status); setToday(j.today); setDays(j.days ?? {}); setPending(j.pending);
    setSel((s) => s ?? j.reports?.[0]?.id ?? null);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, asked ? 5000 : 60000), n = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(t); clearInterval(n); };
  }, [load, asked]);

  useEffect(() => {
    if (!sel) return;
    setRep(null);
    fetch(`/api/ai-reports?id=${sel}`, { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then(setRep);
  }, [sel]);

  useEffect(() => {                                  // a newly finished on-demand report opens by itself
    if (!asked || !list?.length) return;
    const top = list[0];
    if (top.trigger === "manual" && new Date(top.created_at).getTime() > asked - 5000) {
      setAsked(null); setSel(top.id); toast("success", "New AI report ready");
      document.getElementById("report-reader")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (now - asked > 180e3) { setAsked(null); toast("info", "The report is taking longer than usual", "Is the PC running?"); }
  }, [list, asked, now, toast]);

  const generate = async (window: "30m" | "today") => {
    const r = await fetch("/api/ai-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ window }) });
    if (!r.ok) { toast("error", "Could not ask for a report"); return; }
    setAsked(Date.now()); toast("info", "Generating report…", "This takes about 20–60 seconds.");
  };

  // ---------------------------------------------------------------- derived numbers for today
  const rooms = useMemo(() => Object.keys(today?.rooms ?? {}).sort((a, b) => ROOM_SLOTS.indexOf(a) - ROOM_SLOTS.indexOf(b)), [today]);
  const d = useMemo(() => {
    const R = today?.rooms ?? {};
    const steps = new Map<string, Record<string, number | string>>();
    const mix = new Map<string, { w: number; acc: Record<string, number> }>();
    for (const room of rooms) {
      for (const s of R[room].timeline_10min ?? []) {
        const row = steps.get(s.from) ?? { t: s.from };
        row[room] = s.avg_people; row[`${room} standing`] = s.standing_pct;
        steps.set(s.from, row);
        const m = mix.get(s.from) ?? { w: 0, acc: {} };
        const w = Math.max(s.avg_people, 0.01);
        for (const [k, v] of Object.entries(s.activity_pct ?? {})) m.acc[k] = (m.acc[k] ?? 0) + v * w;
        m.w += w; mix.set(s.from, m);
      }
    }
    const people = [...steps.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
    const activity = [...mix.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([t, m]) => ({ t, ...Object.fromEntries(ACTS.map((k) => [k, r1((m.acc[k] ?? 0) / m.w)])) }));
    const roomMix = rooms.map((room) => ({ room, ...Object.fromEntries(ACTS.map((k) => [k, R[room].activity_pct[k] ?? 0])) }));
    // whole-office figures, weighted by how many people each room had
    const W = rooms.reduce((a, r) => a + R[r].people_avg * R[r].samples, 0) || 1;
    const wavg = (f: (x: Room) => number) => r1(rooms.reduce((a, r) => a + f(R[r]) * R[r].people_avg * R[r].samples, 0) / W);
    const peak = rooms.reduce<{ n: number; room: string }>((a, r) => R[r].people_peak > a.n ? { n: R[r].people_peak, room: r } : a, { n: 0, room: "" });
    const last = people[people.length - 1];
    return {
      people, activity, roomMix, peak,
      latest: last ? r1(rooms.reduce((a, r) => a + (Number(last[r]) || 0), 0)) : null,
      focus: wavg((x) => x.activity_pct["computer work"] ?? 0),
      noTask: wavg((x) => x.activity_pct["no task detected"] ?? 0),
      standing: wavg((x) => x.posture_pct.standing ?? 0),
      hours: r1(Math.max(0, ...rooms.map((r) => R[r].minutes_observed)) / 60),
    };
  }, [today, rooms]);

  const daily = useMemo(() => Object.entries(days).slice(-14).map(([day, R]) => ({
    day: new Date(day + "T12:00:00+05:30").toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
    ...Object.fromEntries(Object.entries(R).map(([room, s]) => [room, s.activity_pct["computer work"] ?? 0])),
  })), [days]);
  const dailyRooms = useMemo(() => [...new Set(Object.values(days).flatMap((R) => Object.keys(R)))].sort((a, b) => ROOM_SLOTS.indexOf(a) - ROOM_SLOTS.indexOf(b)), [days]);

  const reportsToday = (list ?? []).filter((m) => m.created_at.slice(0, 10) === today?.date);
  const costToday = reportsToday.reduce((a, m) => a + (m.cost_usd ?? 0), 0);
  const online = !!status && now - new Date(status.at).getTime() < 3 * 60e3;
  const hasToday = rooms.length > 0;
  const actsPresent = ACTS.filter((k) => d.activity.some((r) => (r as Record<string, number | string>)[k] as number > 0) || d.roomMix.some((r) => (r as Record<string, number | string>)[k] as number > 0));

  return (
    <div className="space-y-6">
      <PageHeader title="AI reports"
        description="Team behaviour from the live camera analysis, and the organisational-behaviour reports AI writes from it. Room and team level only: no individuals, no images."
        actions={<>
          <Button variant="outline" size="sm" icon="calendar" disabled={!!asked} onClick={() => generate("today")}>Report on today</Button>
          <Button size="sm" icon="spark" loading={!!asked} onClick={() => generate("30m")}>Generate now</Button>
        </>}
        meta={<>
          <MetaChip tone={online ? undefined : "bad"}><Icon name={online ? "cpu" : "wifiOff"} size={13} />
            {online ? `Analysing ${status!.rooms_now.length ? status!.rooms_now.join(", ") : "no AI camera"}` : "Reporter offline"}</MetaChip>
          {online && <MetaChip><Icon name="clock" size={13} />Next automatic report {status!.next_report}</MetaChip>}
          {today && <MetaChip><Icon name="refresh" size={13} />Figures updated {time(today.at)}</MetaChip>}
          {pending > 0 && <MetaChip><Spinner size={11} />{pending} request{pending > 1 ? "s" : ""} waiting</MetaChip>}
        </>} />

      {/* ------------------------------------------------ headline numbers (today) */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="People in view" icon="users" highlight value={d.latest ?? "—"} hint="last 10 min, all AI rooms" loading={list === null} />
        <Stat label="Peak today" icon="peak" value={hasToday ? d.peak.n : "—"} hint={hasToday ? d.peak.room : "no data yet"} loading={list === null} />
        <Stat label="Computer work" icon="activity" value={hasToday ? `${d.focus}%` : "—"} hint="share of people seen" loading={list === null} />
        <Stat label="Standing" icon="user" value={hasToday ? `${d.standing}%` : "—"} hint="share of people seen" loading={list === null} />
        <Stat label="Observed today" icon="clock" value={hasToday ? `${d.hours} h` : "—"} hint={`${rooms.length} room${rooms.length === 1 ? "" : "s"}`} loading={list === null} />
        <Stat label="AI reports today" icon="file" value={reportsToday.length} hint={costToday ? `cost $${costToday.toFixed(2)}` : "every 30 min"} loading={list === null} />
      </div>

      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-muted">Today{today ? ` · ${date(today.at)}` : ""}</h2>
        <Segmented label="Show as" value={view} onChange={setView} options={[{ value: "chart", label: "Charts" }, { value: "table", label: "Tables" }]} />
      </div>

      {/* ------------------------------------------------ charts */}
      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title="People in each room" sub="Average people in view, 10-minute steps" icon="users">
          {!hasToday ? <Empty /> : view === "table"
            ? <Table head={["Time", ...rooms]} rows={d.people.map((r) => [String(r.t), ...rooms.map((x) => r[x] ?? "—")])} />
            : <>
              <div className="h-60"><ResponsiveContainer>
                <LineChart data={d.people} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis tick={axis} allowDecimals={false} tickLine={false} axisLine={false} width={40} />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }} />
                  {rooms.map((r) => <Line key={r} dataKey={r} name={r} stroke={roomColor(r)} strokeWidth={2} dot={false}
                    activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} connectNulls />)}
                </LineChart>
              </ResponsiveContainer></div>
              <Legend items={rooms.map((r) => ({ name: r, color: roomColor(r), value: `avg ${today!.rooms[r].people_avg} · peak ${today!.rooms[r].people_peak}` }))} />
            </>}
        </Panel>

        <Panel title="What the team was doing, by room" sub="Share of people seen, whole day so far" icon="layers">
          {!hasToday ? <Empty /> : view === "table"
            ? <Table head={["Room", ...actsPresent]} rows={d.roomMix.map((r) => [r.room, ...actsPresent.map((k) => `${(r as Record<string, number | string>)[k]}%`)])} />
            : <>
              <div style={{ height: Math.max(120, rooms.length * 56 + 40) }}><ResponsiveContainer>
                <BarChart data={d.roomMix} layout="vertical" margin={{ top: 4, right: 8, bottom: 0, left: 8 }} barCategoryGap={14}>
                  <XAxis type="number" domain={[0, 100]} tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} unit="%" />
                  <YAxis type="category" dataKey="room" tick={axis} tickLine={false} axisLine={false} width={92} />
                  <Tooltip {...tip} cursor={{ fill: "var(--subtle)" }} formatter={(v) => `${v}%`} />
                  {actsPresent.map((k, i) => <Bar key={k} dataKey={k} name={k} stackId="a" fill={ACT_COLOR[k]} stroke="var(--panel)" strokeWidth={2}
                    radius={i === actsPresent.length - 1 ? [0, 4, 4, 0] : 0} maxBarSize={30} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer></div>
              <Legend items={actsPresent.map((k) => ({ name: k, color: ACT_COLOR[k] }))} />
            </>}
        </Panel>

        <Panel title="Activity through the day" sub="All AI rooms together, share of people seen per 10 minutes" icon="activity">
          {!hasToday ? <Empty /> : view === "table"
            ? <Table head={["Time", ...actsPresent]} rows={d.activity.map((r) => [r.t, ...actsPresent.map((k) => `${(r as Record<string, number | string>)[k]}%`)])} />
            : <>
              <div className="h-60"><ResponsiveContainer>
                <AreaChart data={d.activity} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={44} domain={[0, 100]} unit="%" />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }} formatter={(v) => `${v}%`} />
                  {actsPresent.map((k) => <Area key={k} dataKey={k} name={k} stackId="a" type="monotone" fill={ACT_COLOR[k]} fillOpacity={0.85}
                    stroke="var(--panel)" strokeWidth={1} isAnimationActive={false} />)}
                </AreaChart>
              </ResponsiveContainer></div>
              <Legend items={actsPresent.map((k) => ({ name: k, color: ACT_COLOR[k] }))} />
            </>}
        </Panel>

        <Panel title="Movement" sub="Share of people standing, 10-minute steps" icon="user">
          {!hasToday ? <Empty /> : view === "table"
            ? <Table head={["Time", ...rooms]} rows={d.people.map((r) => [String(r.t), ...rooms.map((x) => r[`${x} standing`] != null ? `${r[`${x} standing`]}%` : "—")])} />
            : <>
              <div className="h-60"><ResponsiveContainer>
                <LineChart data={d.people} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="t" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={24} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={44} domain={[0, 100]} unit="%" />
                  <Tooltip {...tip} cursor={{ stroke: "var(--line-strong)" }} formatter={(v) => `${v}%`} />
                  {rooms.map((r) => <Line key={r} dataKey={`${r} standing`} name={r} stroke={roomColor(r)} strokeWidth={2} dot={false}
                    activeDot={{ r: 4, stroke: "var(--panel)", strokeWidth: 2 }} isAnimationActive={false} connectNulls />)}
                </LineChart>
              </ResponsiveContainer></div>
              <Legend items={rooms.map((r) => ({ name: r, color: roomColor(r), value: `${today!.rooms[r].posture_pct.standing ?? 0}% today` }))} />
            </>}
        </Panel>

        <Panel title="Day by day" sub="Computer work share per room, last 14 days" icon="chart" className="xl:col-span-2">
          {daily.length === 0 ? <Empty text="Builds up from today onwards." /> : view === "table"
            ? <Table head={["Day", ...dailyRooms]} rows={daily.map((r) => [r.day, ...dailyRooms.map((x) => (r as Record<string, number | string>)[x] != null ? `${(r as Record<string, number | string>)[x]}%` : "—")])} />
            : <>
              <div className="h-56"><ResponsiveContainer>
                <BarChart data={daily} margin={{ top: 8, right: 8, bottom: 0, left: -16 }} barGap={2}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="day" tick={axis} tickLine={false} axisLine={{ stroke: "var(--line)" }} />
                  <YAxis tick={axis} tickLine={false} axisLine={false} width={44} domain={[0, 100]} unit="%" />
                  <Tooltip {...tip} cursor={{ fill: "var(--subtle)" }} formatter={(v) => `${v}%`} />
                  {dailyRooms.map((r) => <Bar key={r} dataKey={r} name={r} fill={roomColor(r)} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer></div>
              <Legend items={dailyRooms.map((r) => ({ name: r, color: roomColor(r) }))} />
            </>}
        </Panel>
      </div>

      {/* ------------------------------------------------ reports */}
      <div id="report-reader" className="grid scroll-mt-6 gap-5 lg:grid-cols-[320px_1fr]">
        <div className="card max-h-[80vh] overflow-y-auto p-1.5">
          <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-faint">AI reports{list ? ` · ${list.length}` : ""}</p>
          {list === null ? <div className="grid place-items-center py-10"><Spinner /></div>
            : list.length === 0 ? <p className="px-4 py-8 text-sm text-muted">No reports yet. The first one comes at the next half hour, or press Generate now.</p>
            : list.map((m) => (
              <button key={m.id} type="button" onClick={() => setSel(m.id)}
                className={`block w-full rounded-lg px-3 py-2.5 text-left transition ${sel === m.id ? "bg-accent/10 ring-1 ring-accent/40" : "hover:bg-subtle/70"}`}>
                <div className="flex items-center gap-2 text-[11px] text-muted">
                  <span>{date(m.from)} · {time(m.from)}–{time(m.to)}</span>
                  {m.trigger === "manual" && <span className="rounded bg-subtle px-1">on demand</span>}
                  {m.status !== "ok" && <span className="rounded bg-subtle px-1">{m.status === "no_data" ? "no data" : "failed"}</span>}
                </div>
                <p className="mt-0.5 text-sm font-medium leading-snug">{m.title}</p>
                {m.rooms?.length > 0 && <p className="mt-0.5 truncate text-xs text-muted">{m.rooms.join(", ")}</p>}
              </button>
            ))}
        </div>

        <div className="card min-h-[300px] px-6 py-5">
          {!sel ? <p className="text-sm text-muted">Select a report.</p>
            : !rep ? <div className="grid place-items-center py-16"><Spinner /></div>
            : <ReportView rep={rep} view={view} />}
        </div>
      </div>
    </div>
  );
}

function ReportView({ rep, view }: { rep: Report; view: "chart" | "table" }) {
  const rooms = Object.keys(rep.stats ?? {}).sort((a, b) => ROOM_SLOTS.indexOf(a) - ROOM_SLOTS.indexOf(b));
  const steps = useMemo(() => {
    const m = new Map<string, Record<string, number | string>>();
    for (const r of rooms) for (const s of rep.stats![r].timeline_10min ?? []) {
      const row = m.get(s.from) ?? { t: s.from }; row[r] = s.avg_people; m.set(s.from, row);
    }
    return [...m.values()].sort((a, b) => String(a.t).localeCompare(String(b.t)));
  }, [rep, rooms]);
  return (
    <article className="space-y-5">
      <header className="space-y-1 border-b border-line pb-4">
        <p className="text-xs text-muted">{date(rep.from)} · {time(rep.from)}–{time(rep.to)} IST · {rep.kind} · {rep.trigger === "manual" ? "generated on demand" : "automatic"}</p>
        <h2 className="text-lg font-semibold">{rep.title}</h2>
        {rep.summary && <p className="text-sm text-muted">{rep.summary}</p>}
      </header>

      {rooms.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {rooms.map((room) => {
            const s = rep.stats![room];
            return (
              <div key={room} className="rounded-xl border border-line px-4 py-3">
                <p className="flex items-center gap-2 text-sm font-medium"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: roomColor(room) }} />{room}</p>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                  {[["avg people", s.people_avg], ["peak", s.people_peak], ["occupied", `${s.room_occupied_pct}%`]].map(([k, v]) => (
                    <div key={k as string} className="rounded-lg bg-subtle/70 py-1.5"><div className="num text-lg font-semibold">{v}</div><div className="text-[11px] text-muted">{k}</div></div>
                  ))}
                </div>
                {/* activity mix as one segmented bar, with a legend below */}
                <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-subtle" role="img"
                  aria-label={Object.entries(s.activity_pct).map(([k, v]) => `${k} ${v}%`).join(", ")}>
                  {ACTS.filter((k) => s.activity_pct[k]).map((k) => (
                    <span key={k} title={`${k}: ${s.activity_pct[k]}%`} style={{ width: `${s.activity_pct[k]}%`, background: ACT_COLOR[k] }} className="h-full border-r-2 border-[var(--panel)] last:border-r-0" />
                  ))}
                </div>
                <ul className="mt-2 space-y-0.5 text-xs">
                  {ACTS.filter((k) => s.activity_pct[k]).map((k) => (
                    <li key={k} className="flex items-center gap-2"><span className="h-2 w-2 rounded-sm" style={{ background: ACT_COLOR[k] }} />
                      <span className="flex-1">{k}</span><span className="tabular-nums text-muted">{s.activity_pct[k]}%</span></li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-muted">{s.minutes_observed} min observed · standing {s.posture_pct.standing ?? 0}%</p>
              </div>
            );
          })}
        </div>
      )}

      {steps.length > 1 && (view === "table"
        ? <Table head={["Time", ...rooms]} rows={steps.map((r) => [String(r.t), ...rooms.map((x) => r[x] ?? "—")])} />
        : <div>
          <p className="mb-1 text-xs font-medium text-muted">People in view during this report (10-minute steps)</p>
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

      {rep.markdown ? <Md text={rep.markdown} /> : rep.status !== "ok" && <p className="text-sm text-muted">{rep.summary}</p>}
      <footer className="border-t border-line pt-3 text-[11px] text-muted">
        Written by {rep.model ?? "AI"} from camera estimates{rep.cost_usd != null ? ` · cost $${rep.cost_usd.toFixed(3)}` : ""}.
        Camera-based numbers can be wrong (people hidden or off-camera, posture or activity misread). Use as a conversation starter, never to judge individuals.
      </footer>
    </article>
  );
}
