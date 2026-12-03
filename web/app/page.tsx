"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase, DEVICE, CAMERAS, GATEWAY_DEVICE, type Device, type Cabin, type PersonCard, type ObjectEvent, type Visit, type PersonDay } from "@/lib/supabase";
import { dur, time } from "@/lib/format";
import AiCameras from "@/components/AiCameras";
import StatusPill, { MetaChip } from "@/components/StatusPill";
import PageHeader from "@/components/ui/PageHeader";
import Stat from "@/components/ui/Stat";
import { Card, CardHeader, TableWrap } from "@/components/ui/Card";
import Badge, { type Tone } from "@/components/ui/Badge";
import { Alert, EmptyState, Skeleton } from "@/components/ui/Feedback";
import Icon from "@/components/ui/Icon";

function istMidnightIso() {
  const ist = new Date(Date.now() + 5.5 * 3600e3);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600e3).toISOString();
}
const pct = (x: number | null | undefined) => (x == null ? "" : `${Math.round(x * 100)}%`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function LivePage() {
  const [cabin, setCabin] = useState<Cabin | null>(null);
  const [dev, setDev] = useState<Device | null>(null);
  const [objLog, setObjLog] = useState<ObjectEvent[]>([]);
  const [left, setLeft] = useState<Visit[]>([]);
  const [days, setDays] = useState<PersonDay[]>([]);
  const [logFilter, setLogFilter] = useState("all");
  const [now, setNow] = useState(Date.now());
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [gwUrl, setGwUrl] = useState<string | null>(null);

  // NVR cameras have no tunnel of their own: their person photos come through the Pi's NVR gateway
  const camKey = CAMERAS.find((c) => c.id === DEVICE && c.id.startsWith("nvr-"))?.key ?? null;
  useEffect(() => {
    if (!camKey) return;
    const load = () => supabase.from("devices").select("video_url").eq("id", GATEWAY_DEVICE).maybeSingle()
      .then(({ data }) => setGwUrl((data as { video_url: string | null } | null)?.video_url ?? null));
    load();
    const t = setInterval(load, 60e3);
    return () => clearInterval(t);
  }, [camKey]);

  const loadLogs = useCallback(async () => {
    const since = istMidnightIso();
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const [o, v, pd] = await Promise.all([
      supabase.from("object_events").select("*").eq("device_id", DEVICE).gte("in_time", since)
        .order("in_time", { ascending: false }).limit(300),
      supabase.from("visits").select("*").eq("device_id", DEVICE).eq("source", "frame").eq("status", "completed")
        .gte("in_time", since).order("out_time", { ascending: false }).limit(10),
      supabase.from("person_days").select("*").eq("device_id", DEVICE).eq("day", today).order("person_no"),
    ]);
    setDays((pd.data as PersonDay[]) ?? []);
    setObjLog((o.data as ObjectEvent[]) ?? []);
    setLeft((v.data as Visit[]) ?? []);
  }, []);

  useEffect(() => {
    (async () => {
      await supabase.rpc("refresh_online");
      const [c, d] = await Promise.all([
        supabase.from("live_cabin").select("*").eq("device_id", DEVICE).maybeSingle(),
        supabase.from("devices").select("id,name,last_seen,online,fps,cpu_temp,source,error,video_url")
          .eq("id", DEVICE).maybeSingle(),
      ]);
      if (c.error || d.error) setErr((c.error || d.error)!.message);
      setCabin(c.data as Cabin | null);
      setDev(d.data as Device | null);
      await loadLogs();
      setReady(true);
    })();
    const ch = supabase.channel("cabin-" + DEVICE)
      .on("postgres_changes", { event: "*", schema: "public", table: "live_cabin", filter: `device_id=eq.${DEVICE}` },
        (p) => setCabin(p.new as Cabin))
      .on("postgres_changes", { event: "*", schema: "public", table: "devices", filter: `id=eq.${DEVICE}` },
        (p) => setDev((old) => ({ ...(old as Device), ...(p.new as Device) })))
      .on("postgres_changes", { event: "*", schema: "public", table: "object_events", filter: `device_id=eq.${DEVICE}` },
        () => loadLogs())
      .on("postgres_changes", { event: "*", schema: "public", table: "visits", filter: `device_id=eq.${DEVICE}` },
        () => loadLogs())
      .subscribe();
    const t = setInterval(() => setNow(Date.now()), 1000);
    const ro = setInterval(() => { supabase.rpc("refresh_online").then(() => loadLogs()); }, 30e3);
    return () => { supabase.removeChannel(ch); clearInterval(t); clearInterval(ro); };
  }, [loadLogs]);

  // Pi sends data at least every 15 s (snapshot) and a heartbeat every 20 s -> silent for 45 s = offline
  const lastMs = Math.max(dev?.last_seen ? new Date(dev.last_seen).getTime() : 0,
    cabin?.updated_at ? new Date(cabin.updated_at).getTime() : 0);
  const online = lastMs > 0 && now - lastMs < 45e3;
  const fresh = !!cabin && now - new Date(cabin.updated_at).getTime() < 45e3;
  const temp = dev?.cpu_temp ?? cabin?.system?.temp ?? null;
  const hot = (temp ?? 0) >= 80;

  const objectRows = useMemo(() => {
    const names = new Set([...Object.keys(cabin?.objects_now ?? {}), ...Object.keys(cabin?.objects_unique ?? {})]);
    return [...names].sort().map((n) => ({ name: n, now: fresh ? cabin?.objects_now?.[n] ?? 0 : 0, unique: cabin?.objects_unique?.[n] ?? 0 }));
  }, [cabin, fresh]);
  const logLabels = useMemo(() => [...new Set(objLog.map((e) => e.label))].sort(), [objLog]);
  const shownLog = objLog.filter((e) => logFilter === "all" || e.label === logFilter);
  const people = fresh ? cabin?.people ?? [] : [];
  const camErr = fresh ? cabin?.system?.camera_error : online ? dev?.error : null;
  const objectsInView = fresh ? Object.values(cabin?.objects_now ?? {}).reduce((a, b) => a + b, 0) : "–";

  return (
    <div className="space-y-6">
      <PageHeader title="Live overview" description="Every camera with AI switched on, live. Details below are for the camera you click."
        meta={<>
          <StatusPill online={online} lastMs={lastMs} now={now} label={dev?.name ?? DEVICE} />
          {online && cabin?.system?.mode && (
            <MetaChip><Icon name="activity" size={13} />{cabin.system.mode === "IDLE" ? "Idle · nobody seen" : "Active"}</MetaChip>)}
          {online && cabin?.system?.fps != null && <MetaChip><Icon name="gauge" size={13} /><span className="num">{cabin.system.fps} fps</span></MetaChip>}
          {online && temp != null && (
            <MetaChip tone={hot ? "bad" : undefined}><Icon name="thermo" size={13} />
              <span className="num">{temp} °C</span>{hot && " · too hot, models slowed"}</MetaChip>)}
          {camErr && <MetaChip tone="warn"><Icon name="alert" size={13} />{camErr}</MetaChip>}
        </>} />

      {err && <Alert tone="bad" title="Database error">{err}</Alert>}

      <AiCameras />

      <div className="flex items-center gap-2 pt-1">
        <Icon name="activity" size={16} className="text-accent" />
        <h2 className="text-lg font-semibold tracking-tight">Details · {dev?.name ?? "camera"}</h2>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="In cabin now" value={fresh ? cabin?.in_cabin ?? 0 : "–"} icon="users" highlight loading={!ready}
          hint={fresh ? (people.length ? `${people.length} tracked in view` : "Nobody in view") : online ? "Waiting for data" : "Camera offline"} />
        <Stat label="Visitors today" value={cabin?.visitors_today ?? 0} icon="door" loading={!ready} hint="Unique people since midnight" />
        <Stat label="Most at once today" value={cabin?.peak_today ?? 0} icon="peak" loading={!ready} hint="Peak occupancy" />
        <Stat label="Objects in view" value={objectsInView} icon="box" loading={!ready}
          hint={objectRows.length ? `${objectRows.filter((r) => r.now).length} kinds right now` : "Nothing detected"} />
      </div>

      <div className="grid gap-4">
        {/* objects table */}
        <Card className="flex flex-col overflow-hidden">
          <CardHeader title="Objects" icon="box" count={objectRows.length || undefined}
            description="In view right now and unique items seen today" />
          {!ready ? <ListSkeleton /> : objectRows.length === 0
            ? <EmptyState compact icon="box" title="No objects seen today" description="Detected items will be listed here." />
            : (
              <TableWrap maxHeight="max-h-[420px]">
                <table className="data-table compact">
                  <thead><tr><th>Object</th><th className="r">In view now</th><th className="r">Unique today</th></tr></thead>
                  <tbody>
                    {objectRows.map((r) => (
                      <tr key={r.name} className="num">
                        <td className="font-medium capitalize">{r.name}</td>
                        <td className="r">{r.now ? <Badge tone="accent">{r.now}</Badge> : <span className="text-faint">0</span>}</td>
                        <td className="r text-muted">{r.unique}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
        </Card>
      </div>

      {/* people */}
      <section className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold tracking-tight">People in view</h2>
          {people.length > 0 && <Badge tone="accent" dot pulse>{people.length} live</Badge>}
        </div>
        {!ready ? (
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{[0, 1].map((i) => <Skeleton key={i} className="h-64 rounded-[14px]" />)}</div>
        ) : people.length === 0
          ? <Card><EmptyState icon={online ? "users" : "wifiOff"} title={online ? "Nobody in view" : "Camera offline"}
              description={online ? "People appear here as soon as the camera sees them." : "Live people cards return when the Pi is back online."} /></Card>
          : <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{people.map((p) => <Person key={p.id} p={p} now={now} videoUrl={!online ? null : dev?.video_url ?? (camKey && gwUrl ? `${gwUrl}/ai/${camKey}` : null)} />)}</div>}
      </section>

      <Card className="overflow-hidden">
        <CardHeader title="People today" icon="user" count={days.length || undefined}
          description="Each person is recognised when they come back, so visits add up to one total" />
        {days.length === 0 ? <EmptyState compact icon="user" title="No one yet today" description="People are listed after their first visit." /> : (
          <TableWrap maxHeight="max-h-96" minWidth={640}>
            <table className="data-table">
              <thead><tr><th>Person</th><th>Now</th><th className="r">Times in</th><th className="r">Time in cabin</th><th>In → out</th></tr></thead>
              <tbody>
                {days.map((d) => {
                  const liveEnd = online ? now : lastMs;
                  const live = d.inside && d.current_in ? Math.max(0, (liveEnd - new Date(d.current_in).getTime()) / 1000) : 0;
                  return (
                    <tr key={d.person_no}>
                      <td><PersonName no={d.person_no} /></td>
                      <td>{!d.inside ? <Badge>Out</Badge> : online ? <Badge tone="good" dot>Inside</Badge> : <Badge tone="warn">Camera offline</Badge>}</td>
                      <td className="num r">{d.entries}</td>
                      <td className="num r font-semibold">{dur(d.total_s + live)}</td>
                      <td className="text-muted">
                        <div className="num flex flex-wrap gap-1.5">
                          {d.sessions.map((x, i) => (
                            <span key={i} className="rounded-md bg-subtle px-1.5 py-0.5 text-xs ring-1 ring-line ring-inset">
                              {time(x.in)} → {x.out ? time(x.out) : online ? <span className="font-medium text-good">now</span> : <span className="text-warn">?</span>}
                            </span>))}
                        </div>
                      </td>
                    </tr>);
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-5">
        {/* object activity log */}
        <Card className="overflow-hidden xl:col-span-3">
          <CardHeader title="Object activity today" icon="layers" count={shownLog.length || undefined}
            description="When each item came into and left the camera's view"
            actions={
              <select value={logFilter} onChange={(e) => setLogFilter(e.target.value)} className="field" aria-label="Filter objects">
                <option value="all">All objects</option>
                {logLabels.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>} />
          {shownLog.length === 0 ? <EmptyState compact icon="layers" title="Nothing logged yet" description="Object movements appear here during the day." /> : (
            <TableWrap maxHeight="max-h-96" minWidth={480}>
              <table className="data-table compact">
                <thead><tr><th>Object</th><th>Came in</th><th>Went out</th><th className="r">In view for</th></tr></thead>
                <tbody>
                  {shownLog.map((e) => (
                    <tr key={e.id} className="num">
                      <td className="font-medium capitalize">{e.label}</td>
                      <td>{time(e.in_time)}</td>
                      <td>{e.status !== "in_view" ? time(e.out_time) : online ? <Badge tone="good" dot>Still in view</Badge>
                        : <Badge tone="warn" title="The Pi went offline; we do not know when it left">Camera offline</Badge>}</td>
                      <td className="r">{dur(e.status === "in_view" ? Math.max(0, ((online ? now : lastMs) - new Date(e.in_time).getTime()) / 1000) : e.duration_s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>

        {/* recently left */}
        <Card className="overflow-hidden xl:col-span-2">
          <CardHeader title="Recently left" icon="logout" description="The last 10 people who walked out" />
          {left.length === 0 ? <EmptyState compact icon="logout" title="Nobody has left yet today" /> : (
            <TableWrap minWidth={420}>
              <table className="data-table compact">
                <thead><tr><th>Person</th><th>Left at</th><th>Was doing</th><th className="r">Time in cabin</th></tr></thead>
                <tbody>
                  {left.map((v) => (
                    <tr key={v.id}>
                      <td className="nw font-medium">{v.person_no ? `Person ${v.person_no}` : `#${v.track_id}`}</td>
                      <td className="num">{time(v.out_time)}</td>
                      <td className="text-muted">{v.doing ?? "–"}</td>
                      <td className="num r">{dur(v.duration_s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return <div className="space-y-2 px-5 pb-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>;
}

function PersonName({ no }: { no: number }) {
  return (
    <span className="flex items-center gap-2.5 font-medium whitespace-nowrap">
      <span className="num grid h-7 w-7 place-items-center rounded-full bg-accent/10 text-xs font-semibold text-accent">{no}</span>
      Person {no}
    </span>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[84px_1fr] gap-3 border-t border-line py-2">
      <dt className="text-muted">{k}</dt><dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Person({ p, now, videoUrl }: { p: PersonCard; now: number; videoUrl?: string | null }) {
  // live photo of this person from the Pi (through the tunnel), refreshed every 5 s
  const photo = videoUrl ? `${videoUrl}/person/${p.id}.jpg?t=${Math.floor(now / 5000)}` : null;
  const cur = p.session_in ? (now - new Date(p.session_in).getTime()) / 1000 : null;
  const total = p.done_s != null && cur != null ? p.done_s + cur : null;
  const g = p.gender_estimate;
  const gender = !g ? "off" : g.label === "unknown"
    ? `unknown · face not clearly seen yet (${g.checks}/3 checks)`
    : g.label === "unsure" ? `unsure · estimates disagree (${g.checks} checks)` : `${g.label} (${pct(g.conf)}, ${g.checks} checks)`;
  const ppe = (p.ppe ?? []);
  const attention = [p.attention && p.attention !== "?" ? p.attention : "", p.drowsy ? "DROWSY" : "", p.talking ? "talking" : ""]
    .filter(Boolean).join(" · ");
  const stale = p.seen_ago != null && p.seen_ago > 5;
  const ppeTone = (s: string): Tone => (s === "missing" ? "bad" : s === "seen" ? "good" : "neutral");

  return (
    <Card className={`fade-up overflow-hidden transition-opacity ${stale ? "opacity-60" : ""}`}>
      <div className="flex gap-4 p-4">
        <div className="relative h-36 w-28 shrink-0 overflow-hidden rounded-xl bg-subtle ring-1 ring-line">
          <div className="absolute inset-0 grid place-items-center text-faint"><Icon name="user" size={28} /></div>
          {photo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo} alt={`Person ${p.person_no ?? p.id}`} className="relative h-full w-full bg-black object-cover"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
              onLoad={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "visible"; }} />)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold tracking-wider text-muted uppercase">
              {p.person_no ? `Person ${p.person_no}` : p.identifying ? "Identifying…" : `Person #${p.id}`}
            </span>
            {p.person_no && (p.entries ?? 0) > 1 && <Badge tone="accent">Came back</Badge>}
            {p.idle && <Badge tone="warn" icon="clock">Idle {Math.floor((p.still_s ?? 0) / 60)}m</Badge>}
            {p.drowsy && <Badge tone="bad" icon="alert">Drowsy</Badge>}
            {stale && <Badge>Not seen for {p.seen_ago}s</Badge>}
          </div>
          <div className="mt-1 text-lg leading-snug font-semibold tracking-tight">{p.doing || cap(p.posture || "present")}</div>
          <div className="mt-3 rounded-xl bg-subtle/70 px-3 py-2.5 ring-1 ring-line ring-inset">
            <div className="flex items-center gap-1.5 text-xs text-muted"><Icon name="clock" size={13} />Time in cabin today</div>
            {total != null
              ? <div className="mt-0.5"><span className="num text-xl font-semibold">{dur(total)}</span>
                {(p.entries ?? 0) > 1 && <span className="ml-1.5 text-xs text-muted">this visit {dur(cur)}</span>}</div>
              : <div className="num mt-0.5 text-xl font-semibold">{p.minutes ?? 0} min</div>}
          </div>
        </div>
      </div>
      <dl className="px-4 pb-3 text-[13px]">
        {p.sessions && p.sessions.length > 0 && <Row k="In / out">
          <span className="text-muted">{p.entries}× in today: </span>
          {p.sessions.map(([i, o], k) => <span key={k} className="num mr-2 inline-block">{i.slice(0, 5)}–{o ? o.slice(0, 5) : <span className="font-medium text-good">now</span>}</span>)}
        </Row>}
        <Row k="Gender"><span className="inline-block first-letter:uppercase">{gender}</span></Row>
        <Row k="Attention">{attention || "—"}</Row>
        <Row k="PPE">
          {ppe.length === 0 ? <span className="text-muted">No PPE seen</span> : (
            <span className="flex flex-wrap gap-1.5">
              {ppe.map((x) => (
                <Badge key={x.item} tone={ppeTone(x.state)} icon={x.state === "seen" ? "check" : x.state === "missing" ? "x" : undefined}>
                  {x.item} {x.state === "seen" ? pct(x.conf) : x.state}
                </Badge>))}
            </span>)}
        </Row>
        <Row k="Clothing">
          {!p.clothing || Object.keys(p.clothing).length === 0 ? <span className="text-muted">Checking…</span> : (["upper", "lower"] as const).map((part) => {
            const c = p.clothing?.[part];
            if (!c) return null;
            return (
              <div key={part} className="mb-1.5 last:mb-0">
                <div>{part === "upper" ? "Top" : "Bottom"} · {c.type}{c.sleeves ? ` · ${c.sleeves}` : ""} <span className="text-muted">({pct(c.conf)})</span></div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted">
                  {(c.colours?.list ?? []).map((col) => (
                    <span key={col.name} className="flex items-center gap-1">
                      <span className="inline-block h-3 w-3 rounded-full ring-1 ring-line-strong" style={{ background: col.name }} />
                      <span className="text-fg">{col.name}</span> {pct(col.share)}
                    </span>))}
                  <span className="text-xs">· colour reliability {pct(c.colours?.reliability)}</span>
                </div>
              </div>
            );
          })}
        </Row>
      </dl>
    </Card>
  );
}
