"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, DEVICE, type Device } from "@/lib/supabase";
import { dur, time } from "@/lib/format";
import LiveVideo from "@/components/LiveVideo";
import StatusPill from "@/components/StatusPill";
import PageHeader from "@/components/ui/PageHeader";
import { Card, CardHeader, CardBody, TableWrap } from "@/components/ui/Card";
import Button, { ButtonLink } from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import { MiniStat } from "@/components/ui/Stat";
import Segmented from "@/components/ui/Segmented";
import { Alert, EmptyState, Skeleton } from "@/components/ui/Feedback";
import Icon from "@/components/ui/Icon";
import { useToast } from "@/components/ui/Toast";

type Meal = { status: "eating" | "paused" | "finished"; started: string; last_bite: string; finished: string | null;
  bites: number; duration_s: number; finishes_in_s: number | null };
type Seat = { person: string; person_no: number | null; seated_now: boolean; current_s: number; total_s: number;
  visits: number; sessions: [string, string | null][]; eating_now: boolean; meals_today: number; meal: Meal | null };
type TableData = {
  table_id: string; name: string; state: string; label: string; person_present: boolean; food_present: boolean;
  food_items: string[]; food_related: string[]; other_objects: string[]; person_count: number;
  people_near: { id: number; person_no: number | null; relation: string }[];
  confidence: number; visibility: number; visibility_issues: string[]; state_since: string; pending_state: string | null;
  seated: Seat[]; unique_people_today: number; eating_count: number; camera_moved?: boolean;
  detections: { label: string; conf: number; kind: string }[];
};
type Row = { table_id: string; data: TableData; updated_at: string };
type Cmd = { id: number; kind: string; status: "pending" | "running" | "done" | "failed"; params: { seconds?: number };
  result: { file?: string; analysed?: string; left_s?: number; frames?: number; size_mb?: number; analysed_mb?: number;
    seconds?: number; error?: string } | null;
  created_at: string; started_at: string | null; finished_at: string | null };
type Ev = { id: number; table_id: string; ts: string; from_state: string | null; to_state: string | null;
  prev_duration_s: number | null; kind: string; notes: string[]; food_items: string[]; person_count: number | null };

const SHORT: Record<string, string> = {
  EMPTY_TABLE: "EMPTY TABLE", FOOD_PRESENT_NO_PERSON: "FOOD PRESENT", PERSON_PRESENT_NO_FOOD: "PERSON PRESENT",
  PERSON_AND_FOOD_PRESENT: "PERSON AND FOOD", TABLE_OCCUPIED_NO_FOOD: "ITEMS ON TABLE", SCENE_UNCERTAIN: "SCENE UNCERTAIN",
};
const SUB: Record<string, string> = {
  EMPTY_TABLE: "Nothing on the table, nobody at it", FOOD_PRESENT_NO_PERSON: "Food on the table, nobody at it",
  PERSON_PRESENT_NO_FOOD: "Someone at the table, no food", PERSON_AND_FOOD_PRESENT: "Someone at the table with food",
  TABLE_OCCUPIED_NO_FOOD: "Items on the table (no food, nobody at it)", SCENE_UNCERTAIN: "The camera cannot see the table clearly",
};
// state colours (CSS variables from globals.css so both themes work)
const COL: Record<string, string> = {
  EMPTY_TABLE: "var(--muted)", FOOD_PRESENT_NO_PERSON: "var(--warn)", PERSON_PRESENT_NO_FOOD: "var(--accent)",
  PERSON_AND_FOOD_PRESENT: "var(--good)", TABLE_OCCUPIED_NO_FOOD: "var(--purple)", SCENE_UNCERTAIN: "var(--bad)",
};
const pct = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const hm = (s: string | null | undefined) => (s ? s.slice(0, 5) : "–");

function istMidnightIso() {
  const ist = new Date(Date.now() + 5.5 * 3600e3);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600e3).toISOString();
}

export default function TablePage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [events, setEvents] = useState<Ev[]>([]);
  const [dev, setDev] = useState<Device | null>(null);
  const [filter, setFilter] = useState<"all" | "state" | "seat" | "meal">("all");
  const [now, setNow] = useState(Date.now());
  const [loaded, setLoaded] = useState(false);
  const [cabinAt, setCabinAt] = useState<string | null>(null);   // Pi live data (every <= 15 s) - online check
  const [cmd, setCmd] = useState<Cmd | null>(null);              // latest recording command
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const toast = useToast();

  const loadEvents = useCallback(async () => {
    const { data } = await supabase.from("table_events").select("*").eq("device_id", DEVICE)
      .gte("ts", istMidnightIso()).order("ts", { ascending: false }).limit(300);
    setEvents((data as Ev[]) ?? []);
  }, []);

  const refresh = useCallback(async () => {
    const [t, d, c, k] = await Promise.all([
      supabase.from("live_tables").select("*").eq("device_id", DEVICE).order("table_id"),
      supabase.from("devices").select("id,name,last_seen,online,fps,cpu_temp,source,error,video_url").eq("id", DEVICE).maybeSingle(),
      supabase.from("live_cabin").select("updated_at").eq("device_id", DEVICE).maybeSingle(),
      supabase.from("commands").select("*").eq("device_id", DEVICE).eq("kind", "record").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (!t.error) setRows((t.data as Row[]) ?? []);
    if (!d.error && d.data) setDev(d.data as Device);
    if (!c.error) setCabinAt((c.data as { updated_at: string } | null)?.updated_at ?? null);
    if (!k.error) setCmd(k.data as Cmd | null);
  }, []);

  useEffect(() => {
    (async () => {
      await refresh();
      await loadEvents();
      setLoaded(true);
    })();
    const ch = supabase.channel("tables-" + DEVICE)
      .on("postgres_changes", { event: "*", schema: "public", table: "live_tables", filter: `device_id=eq.${DEVICE}` },
        (p) => {
          if (p.eventType === "DELETE") setRows((r) => r.filter((x) => x.table_id !== (p.old as Row).table_id));
          else setRows((r) => [...r.filter((x) => x.table_id !== (p.new as Row).table_id), p.new as Row]
            .sort((a, b) => a.table_id.localeCompare(b.table_id)));
        })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "table_events", filter: `device_id=eq.${DEVICE}` },
        (p) => setEvents((e) => [p.new as Ev, ...e].slice(0, 300)))
      .on("postgres_changes", { event: "*", schema: "public", table: "devices", filter: `id=eq.${DEVICE}` },
        (p) => setDev((old) => ({ ...(old as Device), ...(p.new as Device) })))
      .on("postgres_changes", { event: "*", schema: "public", table: "live_cabin", filter: `device_id=eq.${DEVICE}` },
        (p) => setCabinAt((p.new as { updated_at: string }).updated_at))
      .on("postgres_changes", { event: "*", schema: "public", table: "commands", filter: `device_id=eq.${DEVICE}` },
        (p) => { const c = p.new as Cmd; if (c.kind === "record") setCmd((old) => (!old || c.id >= old.id ? c : old)); })
      .subscribe();
    const t = setInterval(() => setNow(Date.now()), 1000);
    const r = setInterval(refresh, 20e3);          // safety net if the live connection drops
    return () => { supabase.removeChannel(ch); clearInterval(t); clearInterval(r); };
  }, [loadEvents, refresh]);

  async function startRecording() {
    setRecMsg("sending...");
    try {
      const res = await fetch("/api/record", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seconds: 120 }) });
      const j = await res.json();
      setRecMsg(res.ok ? null : j.error ?? "failed");
      if (res.ok) {
        setCmd(j.command as Cmd);
        toast("success", "Recording requested", "The Pi starts in a few seconds and records for 2 minutes.");
      } else toast("error", "Could not start recording", j.error ?? "failed");
    } catch (e) {
      setRecMsg(String(e));
      toast("error", "Could not start recording", "Network error. Check your connection.");
    }
  }

  const lastMs = Math.max(dev?.last_seen ? new Date(dev.last_seen).getTime() : 0,
    cabinAt ? new Date(cabinAt).getTime() : 0, ...rows.map((r) => new Date(r.updated_at).getTime()));
  const online = lastMs > 0 && now - lastMs < 45e3;
  const shown = useMemo(() => events.filter((e) => filter === "all" || e.kind === filter), [events, filter]);
  const recBusy = cmd && (cmd.status === "pending" || cmd.status === "running");
  const recTotal = cmd?.params.seconds ?? 120;
  // ticks every second in the browser (from when the Pi started), corrected by the Pi's own count
  const recLeft = cmd?.status === "running"
    ? Math.max(0, Math.min(recTotal - Math.floor((now - new Date(cmd.started_at ?? cmd.created_at).getTime()) / 1000),
      (cmd.result?.left_s ?? recTotal) + 3))
    : null;
  const mmss = (x: number) => `${Math.floor(x / 60)}:${String(x % 60).padStart(2, "0")}`;
  const recUrl = (f?: string) => (f && dev?.video_url ? `${dev.video_url}/recordings/${f}` : null);

  return (
    <div className="space-y-6">
      <PageHeader title="Smart table" icon="utensils" eyebrow="Live table monitoring" description="Table state, food, who is seated and meals: detected live by the camera."
        meta={<>
          <StatusPill online={online} lastMs={lastMs} now={now} />
          {rows.length > 0 && <Badge tone="neutral" icon="table">{rows.length} table{rows.length > 1 ? "s" : ""} monitored</Badge>}
        </>} />

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <LiveVideo url={dev?.video_url} online={online} title="Table camera" note="Table zone, food and people are drawn on the picture" />
        </div>

        {/* test recording */}
        <Card className="flex flex-col">
          <CardHeader title="Test recording" icon="record"
            description={<>Records 2 minutes on the Pi: the <b className="font-medium text-fg">analysed video</b> (everything the Pi draws:
              table state, food, people) and the plain picture. Download both when it is done.</>} />
          <CardBody className="flex flex-1 flex-col gap-4">
            <Button variant="destructive" size="lg" className="w-full" onClick={startRecording}
              disabled={!!recBusy || !online} loading={recMsg === "sending..."} icon={recBusy ? undefined : "record"}>
              {recBusy ? (cmd?.status === "pending" ? "Starting…" : "Recording…") : "Record 2 min"}
            </Button>
            {!online && !recBusy && <p className="-mt-2 text-center text-xs text-muted">Available when the camera is online</p>}

            {cmd?.status === "pending" && (
              <Alert tone="warn" icon="clock">Waiting for the Pi to start… (usually a few seconds)</Alert>
            )}

            {cmd?.status === "running" && recLeft != null && (
              <div className="rounded-xl border border-bad/25 bg-bad/[0.05] p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-medium text-bad">
                    <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-bad" />Recording
                  </span>
                  <span className="text-xs text-muted">{cmd.result?.frames ? `${cmd.result.frames} frames so far` : ""}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="num text-4xl font-semibold tracking-tight">{mmss(recLeft)}</span>
                  <span className="text-sm text-muted">left of {mmss(recTotal)}</span>
                </div>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
                  <div className="h-full rounded-full bg-bad transition-all duration-1000" style={{ width: `${100 - (recLeft / recTotal) * 100}%` }} />
                </div>
              </div>
            )}

            {cmd?.status === "done" && (
              <div className="space-y-3 rounded-xl border border-line bg-subtle/60 p-4">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <Icon name="checkCircle" size={16} className="text-good" />
                  Saved {time(cmd.finished_at)} <span className="font-normal text-muted">· {cmd.result?.frames} frames</span>
                </p>
                <div className="flex flex-col gap-2">
                  {recUrl(cmd.result?.analysed) && (
                    <ButtonLink href={recUrl(cmd.result?.analysed)!} download icon="download" className="w-full">
                      Analysed video{cmd.result?.analysed_mb ? ` (${cmd.result.analysed_mb} MB)` : ""}</ButtonLink>)}
                  {recUrl(cmd.result?.file) && (
                    <ButtonLink href={recUrl(cmd.result?.file)!} download variant="outline" icon="download" className="w-full">
                      Plain video{cmd.result?.size_mb ? ` (${cmd.result.size_mb} MB)` : ""}</ButtonLink>)}
                </div>
                {!online && <p className="text-xs text-warn">The Pi is offline. Downloads work when it is on.</p>}
                <p className="text-xs text-muted">Opens in VLC or Windows Media Player (MP4).</p>
              </div>
            )}

            {cmd?.status === "failed" && <Alert tone="bad" title="Recording failed">{cmd.result?.error ?? "unknown error"}</Alert>}
            {recMsg && recMsg !== "sending..." && <Alert tone="bad">{recMsg}</Alert>}
          </CardBody>
        </Card>
      </div>

      {!loaded && <Skeleton className="h-72 rounded-[14px]" />}

      {loaded && rows.length === 0 && (
        <Card>
          <EmptyState icon="table" title="No table set up yet"
            description={<>Open the Pi&apos;s page (http://&lt;pi-ip&gt;:8001), go to <b className="font-medium text-fg">Smart table monitoring</b>,
              click the table&apos;s corners on the camera picture and press <b className="font-medium text-fg">Save zone</b>. It appears here within seconds.</>} />
        </Card>
      )}

      {rows.map((r) => <TableCard key={r.table_id} row={r} now={now} online={online} />)}

      <Card className="overflow-hidden">
        <CardHeader title="Today's log" icon="clock" count={shown.length || undefined}
          description="Every table state change, seat and meal event since midnight"
          actions={<Segmented label="Filter log" value={filter} onChange={setFilter} options={[
            { value: "all", label: "All" }, { value: "state", label: "Table state" },
            { value: "seat", label: "Seats" }, { value: "meal", label: "Meals" }]} />} />
        {shown.length === 0 ? <EmptyState compact icon="clock" title="Nothing logged yet today" /> : (
          <TableWrap maxHeight="max-h-96" minWidth={560}>
            <table className="data-table compact">
              <thead><tr><th>Time</th><th>Table</th><th>What happened</th><th>Details</th></tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.id}>
                    <td className="num whitespace-nowrap">{time(e.ts)}</td>
                    <td className="text-muted">{e.table_id}</td>
                    <td>
                      {e.kind === "state" && e.to_state
                        ? <StatePill state={e.to_state} />
                        : <span className="flex items-center gap-2">
                            <Badge tone={e.kind === "meal" ? "good" : "accent"}>{e.kind === "meal" ? "Meal" : "Seat"}</Badge>
                            {e.notes.join(", ")}</span>}
                    </td>
                    <td className="text-muted">
                      {e.kind === "state"
                        ? <>{e.notes.join(", ")}{e.from_state && ` · was ${SHORT[e.from_state] ?? e.from_state} for ${dur(e.prev_duration_s)}`}
                          {e.food_items.length > 0 && ` · ${e.food_items.join(", ")}`}</>
                        : e.kind === "meal" ? "meal" : "seat"}
                    </td>
                  </tr>))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}

function StatePill({ state }: { state: string }) {
  const c = COL[state] ?? "var(--muted)";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold tracking-wide whitespace-nowrap"
      style={{ color: c, background: `color-mix(in srgb, ${c} 11%, transparent)` }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />{SHORT[state] ?? state}
    </span>
  );
}

function Chips({ items, tone }: { items: string[]; tone?: "good" | "warn" }) {
  if (!items.length) return <span className="text-faint">None</span>;
  return <span className="flex flex-wrap gap-1.5">{items.map((x) => (
    <Badge key={x} tone={tone ?? "neutral"} className="capitalize">{x}</Badge>))}
  </span>;
}

function Field({ label, icon, children }: { label: string; icon: Parameters<typeof Icon>[0]["name"]; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border border-line px-3.5 py-3">
      <Icon name={icon} size={16} className="mt-0.5 text-faint" />
      <div className="min-w-0 flex-1">
        <dt className="text-xs font-medium text-muted">{label}</dt>
        <dd className="mt-1 text-sm">{children}</dd>
      </div>
    </div>
  );
}

function TableCard({ row, now, online }: { row: Row; now: number; online: boolean }) {
  const t = row.data;
  const age = Math.max(0, (now - new Date(row.updated_at).getTime()) / 1000);    // seconds since the snapshot
  const live = online ? age : 0;
  const state = online ? t.state : "SCENE_UNCERTAIN";
  const since = (now - new Date(t.state_since).getTime()) / 1000;
  const c = COL[state];
  return (
    <Card className="fade-up overflow-hidden">
      <div className="h-1" style={{ background: c }} />
      <div className="space-y-5 p-5">
        <div className="flex flex-wrap items-start gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-medium text-muted"><Icon name="table" size={15} />{t.name || t.table_id}</div>
            <div className="mt-2 inline-flex items-center gap-2.5 rounded-xl px-4 py-2"
              style={{ background: `color-mix(in srgb, ${c} 10%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${c} 28%, transparent)` }}>
              <span className="relative flex h-2.5 w-2.5">
                {online && <span className="ping-soft absolute inset-0 rounded-full" style={{ background: c }} />}
                <span className="relative h-2.5 w-2.5 rounded-full" style={{ background: c }} />
              </span>
              <span className="text-xl font-bold tracking-wide sm:text-2xl" style={{ color: c }}>
                {!online ? "CAMERA OFFLINE" : t.camera_moved ? "CAMERA MOVED" : SHORT[t.state]}</span>
            </div>
            <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-muted">
              {online && t.camera_moved ? "The camera view no longer matches the drawn table zone - put the camera back, or redraw the zone on the Pi page."
                : online ? <>{t.state === "TABLE_OCCUPIED_NO_FOOD" && (t.food_related.length + t.other_objects.length) > 0
                  ? `Items on the table: ${[...t.food_related, ...t.other_objects].join(", ")} (no food, nobody at it)` : SUB[t.state]} · for <b className="num font-semibold text-fg">{dur(since)}</b> (since {time(t.state_since)})
                {t.pending_state && <> · changing to {SHORT[t.pending_state]}…</>}</> : "The Pi is offline, so the table state is unknown."}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <MiniStat label="At the table" value={online ? t.person_count : "–"} tone="accent" />
            <MiniStat label="Eating now" value={online ? t.eating_count ?? 0 : "–"} tone="good" />
            <MiniStat label="People today" value={t.unique_people_today ?? 0} />
          </div>
        </div>

        <dl className="grid gap-2.5 md:grid-cols-2">
          <Field label="Food" icon="utensils"><Chips items={online ? t.food_items : []} tone="good" /></Field>
          <Field label="Dishes" icon="layers"><Chips items={online ? t.food_related : []} /></Field>
          <Field label="Other objects" icon="box"><Chips items={online ? t.other_objects : []} /></Field>
          <Field label="Confidence" icon="gauge">
            <div className="flex items-center gap-3">
              <span className="num font-semibold">{pct(t.confidence)}</span>
              <div className="h-1.5 max-w-32 flex-1 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((t.confidence ?? 0) * 100)}%` }} />
              </div>
              <span className="text-muted">visibility {pct(t.visibility)}</span>
            </div>
            {online && t.visibility_issues?.length > 0 && <div className="mt-1 text-[13px] text-warn">{t.visibility_issues.join(", ")}</div>}
          </Field>
        </dl>
      </div>

      <div className="border-t border-line">
        <div className="flex items-center gap-2 px-5 py-3">
          <h3 className="text-sm font-semibold">Seated at this table today</h3>
          {t.seated?.length > 0 && <span className="num rounded-md bg-subtle px-1.5 py-0.5 text-xs text-muted ring-1 ring-line ring-inset">{t.seated.length}</span>}
        </div>
        {!t.seated?.length ? <EmptyState compact icon="users" title="Nobody has sat here yet today" /> : (
          <TableWrap maxHeight="max-h-96" minWidth={760}>
            <table className="data-table">
              <thead>
                <tr><th>Person</th><th>Now</th><th>Meal</th><th className="r">Visits</th><th className="r">Total seated</th><th>Sat → left</th></tr>
              </thead>
              <tbody>
                {t.seated.map((s) => {
                  const sitting = s.seated_now && online;
                  const m = s.meal;
                  const eating = !!m && m.status !== "finished";
                  return (
                    <tr key={s.person}>
                      <td className="nw font-medium">{s.person}</td>
                      <td>{sitting ? <Badge tone="good" dot>Seated {dur(s.current_s + live)}</Badge>
                        : s.seated_now ? <Badge tone="warn">Camera offline</Badge> : <Badge>Left</Badge>}</td>
                      <td>
                        {!m ? <span className="text-faint">Not eaten</span>
                          : m.status === "finished"
                            ? <><span>Finished {hm(m.finished)}</span> <span className="text-muted">· {hm(m.started)}–{hm(m.finished)} · {Math.max(1, Math.round(m.duration_s / 60))} min · {m.bites} bites</span></>
                            : <><Badge tone={s.eating_now ? "good" : "warn"} dot pulse={s.eating_now}>{s.eating_now ? "Eating" : "Paused"} since {hm(m.started)}</Badge>
                              <span className="text-muted"> · {m.bites} bites{!s.eating_now && m.finishes_in_s != null && online && eating
                                ? ` · finished in ${dur(Math.max(0, m.finishes_in_s - live))} if no more bites` : ""}</span></>}
                        {s.meals_today > 1 && <span className="text-muted"> (meal {s.meals_today})</span>}
                      </td>
                      <td className="num r">{s.visits}</td>
                      <td className="num r font-semibold">{dur(s.total_s + (sitting ? live : 0))}</td>
                      <td className="text-muted">
                        <div className="num flex flex-wrap gap-1.5">{s.sessions.map(([a, b], i) => (
                          <span key={i} className="rounded-md bg-subtle px-1.5 py-0.5 text-xs ring-1 ring-line ring-inset">
                            {hm(a)}–{b ? hm(b) : sitting ? <span className="font-medium text-good">now</span> : "?"}</span>))}</div>
                      </td>
                    </tr>);
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </Card>
  );
}
