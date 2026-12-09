"use client";
// Lunch: the live Kitchen camera and the AI lunch reports.
// At 12:55-14:05 the office PC runs the AI on the Kitchen camera (pcedge/ai_schedule.yaml): the team sits on the floor
// there in a circle; the table monitor (floor area) measures sitting, eating, tiffins/food, plus talking detection.
// At 14:05 it writes the lunch report (13:00-14:00). The Conference room can be added back in LUNCH_CAMS + the schedule.
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, GATEWAY_DEVICE } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import { Card, CardHeader, CardBody } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import Icon from "@/components/ui/Icon";
import { useToast } from "@/components/ui/Toast";
import { ReportView, type Meta, type Report } from "@/components/dashboard/Dashboard";

const LUNCH_CAMS = [
  { key: "ch09", room: "Kitchen", title: "Kitchen", note: "Lunch circle on the floor: who sits, eating, tiffins and food, talking; microwave, sink and fridge visits", from: "12:40", to: "14:10" },
  { key: "ch07", room: "Conference", title: "Conference room", note: "Meetings, lunch at the table, calls: who sits, talking, food, cups and phones on the table", from: "00:00", to: "23:59" },
];
const WINDOW = { aiFrom: "12:45", aiTo: "14:05", from: "13:00", to: "14:00" };
type Step = { from: string; avg_people: number; peak_people?: number; standing_pct: number; main_activity: string; activity_pct?: Record<string, number> };
type Today = { date: string; at: string; rooms: Record<string, { timeline_10min?: Step[] }> } | null;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

export default function LunchPage() {
  const toast = useToast();
  const [base, setBase] = useState<string | null>(null);
  const [ai, setAi] = useState<Record<string, boolean>>({});
  const [tick, setTick] = useState(0);
  const [list, setList] = useState<Meta[] | null>(null);
  const [today, setToday] = useState<Today>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [asking, setAsking] = useState<null | "lunch" | "conference">(null);

  // gateway address (tunnel) and which cameras run AI
  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("devices").select("video_url").eq("id", GATEWAY_DEVICE).maybeSingle();
      setBase((data as { video_url: string | null } | null)?.video_url ?? null);
    };
    load();
    const i = setInterval(load, 30000);
    return () => clearInterval(i);
  }, []);
  useEffect(() => {
    if (!base) return;
    const load = () => fetch(`${base}/api/cams`, { cache: "no-store" }).then((r) => r.json())
      .then((j: { cams: { key: string; ai: boolean }[] }) => setAi(Object.fromEntries(j.cams.map((c) => [c.key, c.ai])))).catch(() => {});
    load();
    const i = setInterval(() => { load(); setTick((t) => t + 1); }, 6000);
    return () => clearInterval(i);
  }, [base]);

  // lunch reports + today's numbers
  const loadReports = useCallback(async () => {
    const j = await fetch("/api/ai-reports", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (!j) return;
    const lunch = (j.reports as Meta[]).filter((m) => m.kind === "lunch" || m.kind === "conference");
    setList(lunch); setToday(j.today);
    setSel((s) => s ?? lunch[0]?.id ?? null);
  }, []);
  useEffect(() => { loadReports(); const i = setInterval(loadReports, 60000); return () => clearInterval(i); }, [loadReports]);
  const fetchReport = useCallback((id: string) => fetch(`/api/ai-reports?id=${id}`, { cache: "no-store" }).then((r) => r.ok ? r.json() : null), []);
  useEffect(() => { setRep(null); if (sel) fetchReport(sel).then(setRep); }, [sel, fetchReport]);

  const askNow = async (window: "lunch" | "conference") => {
    setAsking(window);
    const r = await fetch("/api/ai-reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ window }) });
    setAsking(null);
    if (!r.ok) { toast("error", "Could not ask the PC for a report"); return; }
    toast("info", window === "lunch" ? "Writing the lunch report" : "Writing the Conference room report", "Takes about a minute; it appears in the list below.");
    setTimeout(loadReports, 70000);
  };

  // today's lunch hour in 10-minute steps (from the live numbers, updated every 2 minutes)
  const steps = useMemo(() => LUNCH_CAMS.map((c) => ({
    ...c, steps: (today?.rooms[c.room]?.timeline_10min ?? []).filter((s) => s.from >= c.from && s.from < c.to).slice(-12),
  })), [today]);
  const lunchOn = LUNCH_CAMS.some((c) => ai[c.key]);

  return (
    <div className="space-y-6">
      <PageHeader title="Lunch and Conference room" icon="utensils" eyebrow="Kitchen · Conference room"
        description={<>How the team spends lunch in the kitchen circle: sitting, eating, talking and kitchen use, analysed live between {WINDOW.from} and {WINDOW.to}. Team level only: no names, no individual scores, no video stored.</>}
        meta={<>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 text-xs text-muted ring-1 ring-line">
            <span className={`h-1.5 w-1.5 rounded-full ${lunchOn ? "bg-good animate-pulse" : "bg-faint"}`} />
            {lunchOn ? "Lunch AI running now" : `Lunch AI runs ${WINDOW.aiFrom}–${WINDOW.aiTo}`}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 text-xs text-muted ring-1 ring-line">
            <Icon name="file" size={12} /> Lunch report at {WINDOW.aiTo}
          </span>
        </>}
        actions={<div className="flex flex-wrap gap-2">
          <Button variant="outline" icon="spark" loading={asking === "lunch"} onClick={() => askNow("lunch")}>Lunch report now</Button>
          <Button variant="outline" icon="spark" loading={asking === "conference"} onClick={() => askNow("conference")}>Conference report now</Button>
        </div>} />

      {/* ------------------------------------------------ live cameras */}
      <div className={`grid gap-5 ${LUNCH_CAMS.length > 1 ? "lg:grid-cols-2" : ""}`}>
        {LUNCH_CAMS.map((c) => {
          const running = !!ai[c.key];
          const src = !base ? null : running ? `${base}/ai/${c.key}/video` : `${base}/snap/${c.key}.jpg?t=${tick}`;
          return (
            <Card key={c.key} className="overflow-hidden">
              <CardHeader title={c.title} description={c.note} icon="camera"
                actions={<span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${running ? "bg-accent/10 text-accent ring-accent/30" : "bg-subtle text-muted ring-line"}`}>
                  {running ? <><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />AI live</> : "Snapshot"}
                </span>} />
              <div className={`relative aspect-video bg-black ${LUNCH_CAMS.length === 1 ? "mx-auto max-w-5xl" : ""}`}>
                {src ? <img key={running ? "ai" : "snap"} src={src} alt={`${c.title} camera`} className="h-full w-full object-contain" />
                  : <div className="grid h-full place-items-center text-sm text-white/70">Connecting to the office PC…</div>}
                {!running && src && <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white">
                  Picture every few seconds · {c.key === "ch09" ? `AI analysis starts at ${WINDOW.aiFrom}` : "AI analysis when switched on"}</span>}
              </div>
            </Card>);
        })}
      </div>

      {/* ------------------------------------------------ lunch so far (10-minute steps) */}
      <Card>
        <CardHeader title="Live numbers" description="Kitchen at lunch, Conference room while its AI runs: people and what they were doing, 10-minute steps (updates every 2 minutes)" icon="clock" />
        <CardBody>
          {today === null ? <Skeleton className="h-32 w-full" />
            : steps.every((r) => r.steps.length === 0)
              ? <EmptyState compact icon="clock" title="Nothing yet today" description={`Fills in from ${WINDOW.from} while the lunch AI runs.`} />
              : <div className={`grid gap-5 ${steps.length > 1 ? "lg:grid-cols-2" : ""}`}>
                {steps.map((r) => (
                  <div key={r.key}>
                    <p className="mb-2 text-sm font-semibold">{r.room}</p>
                    {r.steps.length === 0 ? <p className="text-sm text-muted">No data yet.</p> : (
                      <div className="overflow-x-auto rounded-xl ring-1 ring-line">
                        <table className="w-full text-[13px]">
                          <thead className="bg-subtle text-left text-muted"><tr>
                            <th className="px-3 py-2 font-medium">Time</th><th className="px-3 py-2 font-medium">People</th>
                            <th className="px-3 py-2 font-medium">Eating</th><th className="px-3 py-2 font-medium">Talking</th>
                            <th className="px-3 py-2 font-medium">Mostly</th></tr></thead>
                          <tbody>{r.steps.map((s) => (
                            <tr key={s.from} className="border-t border-line">
                              <td className="num px-3 py-2 font-medium">{s.from}</td>
                              <td className="num px-3 py-2">{s.avg_people}{s.peak_people ? <span className="text-muted"> (max {s.peak_people})</span> : null}</td>
                              <td className="num px-3 py-2">{s.activity_pct?.["eating / drinking"] ?? 0}%</td>
                              <td className="num px-3 py-2">{s.activity_pct?.["conversation"] ?? 0}%</td>
                              <td className="px-3 py-2 text-muted">{s.main_activity}</td>
                            </tr>))}</tbody>
                        </table>
                      </div>)}
                  </div>))}
              </div>}
        </CardBody>
      </Card>

      {/* ------------------------------------------------ lunch reports */}
      <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
        <aside className="card flex max-h-[80vh] flex-col overflow-hidden">
          <div className="border-b border-line px-4 py-3"><h2 className="text-[15px] font-semibold tracking-tight">Lunch and Conference reports</h2></div>
          <div className="scroll-panel flex-1 space-y-1 overflow-y-auto p-2">
            {list === null ? [0, 1].map((i) => <Skeleton key={i} className="h-14 w-full" />)
              : list.length === 0 ? <p className="px-3 py-8 text-sm text-muted">The first lunch report appears at {WINDOW.aiTo}.</p>
              : list.map((m) => (
                <button key={m.id} type="button" onClick={() => setSel(m.id)} aria-current={sel === m.id ? "true" : undefined}
                  className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors ${sel === m.id ? "bg-accent/10 ring-1 ring-accent/30" : "hover:bg-subtle"}`}>
                  <span className="block truncate text-sm font-medium">{m.kind === "conference" ? "Conference · " : "Lunch · "}{m.title}</span>
                  <span className="text-[11px] text-muted">{day(m.from)} · {hhmm(m.from)}–{hhmm(m.to)}{m.trigger === "manual" ? " · on demand" : ""}</span>
                </button>))}
          </div>
        </aside>
        <div className="card min-h-[260px] px-6 py-6 sm:px-8">
          {!sel ? <EmptyState icon="file" title="No lunch report yet" description={`The AI writes one at ${WINDOW.aiTo} for ${WINDOW.from}–${WINDOW.to}, or press "Lunch report now".`} />
            : !rep ? <div className="space-y-3"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-32 w-full" /></div>
            : <ReportView rep={rep} view="chart" onReload={() => fetchReport(rep.id).then((x) => x && setRep(x))} />}
        </div>
      </div>
    </div>
  );
}
