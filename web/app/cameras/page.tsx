"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, CAMERAS, GATEWAY_DEVICE, MAX_AI } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import Switch from "@/components/ui/Switch";
import Segmented from "@/components/ui/Segmented";

type GwCam = { key: string; name: string; device: string; ai: boolean; can_ai: boolean; snap_age: number | null; snap_err: string | null; has_snap: boolean };
type Gw = { cams: GwCam[]; max_ai: number; mem_free_mb: number; temp: number | null };
type Live = { in_cabin: number; objects: number; updated: number };

/** Snapshot that swaps only when the next picture has loaded (no flicker). */
function Snap({ src, alt }: { src: string | null; alt: string }) {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!src) return;
    const im = new Image();
    im.onload = () => setShown(src);
    im.src = src;
  }, [src]);
  return shown
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={shown} alt={alt} className="absolute inset-0 h-full w-full object-cover" />
    : <div className="absolute inset-0 grid place-items-center text-white/60"><Spinner size={18} /></div>;
}

export default function CamerasPage() {
  const toast = useToast();
  const [base, setBase] = useState<string | null>(null);
  const [gwSeen, setGwSeen] = useState<number>(0);
  const [gw, setGw] = useState<Gw | null>(null);
  const [gwErr, setGwErr] = useState(false);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [tick, setTick] = useState(0);
  const [sel, setSel] = useState<string[] | null>(null);       // user's pending choice; null = follow the Pi
  const [applying, setApplying] = useState<{ cams: string[]; since: number } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  // gateway address (its tunnel URL, sent by the Pi in its heartbeat)
  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("devices").select("video_url,last_seen").eq("id", GATEWAY_DEVICE).maybeSingle();
      const d = data as { video_url: string | null; last_seen: string | null } | null;
      setBase(d?.video_url ?? null);
      setGwSeen(d?.last_seen ? new Date(d.last_seen).getTime() : 0);
    };
    load();
    const t = setInterval(load, 20e3);
    return () => clearInterval(t);
  }, []);

  // camera list + AI state from the gateway, and live numbers of the AI cameras
  const poll = useCallback(async () => {
    if (base) {
      try {
        const r = await fetch(`${base}/api/cams`, { cache: "no-store" });
        if (!r.ok) throw new Error();
        setGw(await r.json()); setGwErr(false);
      } catch { setGwErr(true); }
    }
    const { data } = await supabase.from("live_cabin").select("device_id,in_cabin,objects_now,updated_at").in("device_id", CAMERAS.map((c) => c.id));
    const m: Record<string, Live> = {};
    for (const x of (data ?? []) as { device_id: string; in_cabin: number; objects_now: Record<string, number> | null; updated_at: string }[])
      m[x.device_id] = { in_cabin: x.in_cabin, objects: Object.values(x.objects_now ?? {}).reduce((a, b) => a + b, 0), updated: new Date(x.updated_at).getTime() };
    setLive(m);
  }, [base]);
  // poll fast while cameras are being switched on, so they show up as soon as the Pi has them running
  const switching = applying !== null;
  useEffect(() => {
    poll();
    const p = setInterval(poll, switching ? 1500 : 5000), s = setInterval(() => setTick((k) => k + 1), 5000), n = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(p); clearInterval(s); clearInterval(n); };
  }, [poll, switching]);

  // live numbers pushed by Realtime the moment the Pi sends them (the 5 s poll above is the fallback)
  useEffect(() => {
    const ids = CAMERAS.map((c) => c.id);
    const ch = supabase.channel("cameras-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "live_cabin", filter: `device_id=in.(${ids.join(",")})` }, (msg) => {
        const x = msg.new as { device_id?: string; in_cabin: number; objects_now: Record<string, number> | null; updated_at: string };
        if (!x?.device_id) return;
        setLive((m) => ({ ...m, [x.device_id as string]: { in_cabin: x.in_cabin, updated: new Date(x.updated_at).getTime(),
          objects: Object.values(x.objects_now ?? {}).reduce((a, b) => a + b, 0) } }));
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, []);

  const aiNow = useMemo(() => (gw?.cams ?? []).filter((c) => c.ai).map((c) => c.key), [gw]);
  const chosen = sel ?? aiNow;
  const dirty = sel !== null && (sel.length !== aiNow.length || sel.some((k) => !aiNow.includes(k)));
  const maxAi = gw?.max_ai ?? MAX_AI;

  // finished applying when the Pi reports exactly the requested cameras (or after 2 minutes)
  useEffect(() => {
    if (!applying) return;
    const done = applying.cams.length === aiNow.length && applying.cams.every((k) => aiNow.includes(k));
    if (done || now - applying.since > 120e3) {
      setApplying(null); setSel(null);
      toast(done ? "success" : "info", done ? "AI cameras updated" : "The Pi is still switching cameras", done ? undefined : "Check again in a minute.");
    }
  }, [applying, aiNow, now, toast]);

  const toggle = (key: string) => {
    const cur = chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key];
    if (cur.length > maxAi) { toast("info", `At most ${maxAi} cameras can be processed at once`); return; }
    setSel(cur);
  };
  const apply = async () => {
    const r = await fetch("/api/ai-cameras", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cams: chosen }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast("error", j.error ?? "Could not send the choice to the Pi"); return; }
    setApplying({ cams: chosen, since: Date.now() });
  };

  const gwOnline = !!base && !gwErr && now - gwSeen < 90e3;
  const gwCam = (k: string) => gw?.cams.find((c) => c.key === k);
  const openCam = CAMERAS.find((c) => c.key === open);

  return (
    <div className="space-y-6">
      <PageHeader title="All cameras" icon="grid" eyebrow={`${CAMERAS.length} office cameras`}
        description={`Every office camera. Turn AI on for up to ${maxAi} of them; the rest are shown as snapshots.`}
        meta={<>
          <MetaChip tone={gwOnline ? undefined : "bad"}><Icon name={gwOnline ? "camera" : "wifiOff"} size={13} />
            {gwOnline ? `${(gw?.cams ?? []).filter((c) => c.snap_age != null && c.snap_age < 30).length} cameras live` : "Camera gateway offline"}</MetaChip>
          <MetaChip><Icon name="spark" size={13} />AI on {aiNow.length} of max {maxAi}</MetaChip>
          {gw?.temp != null && gw.temp > 0 && <MetaChip tone={gw.temp >= 82 ? "bad" : undefined}><Icon name="thermo" size={13} />{gw.temp} °C</MetaChip>}
        </>} />

      {(dirty || applying) && (
        <div className="card fade-up flex flex-wrap items-center gap-3 border-accent/30 bg-accent/[0.04] px-5 py-3.5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/10 text-accent"><Icon name="spark" size={16} /></span>
          <p className="flex-1 text-sm">
            {applying ? "Switching AI on… each camera takes about 10 s to start."
              : <>AI will run on <b>{chosen.length ? chosen.map((k) => CAMERAS.find((c) => c.key === k)?.name).join(", ") : "no cameras"}</b>.</>}
          </p>
          {!applying && <Button variant="ghost" size="sm" onClick={() => setSel(null)}>Cancel</Button>}
          <Button size="sm" icon="check" loading={!!applying} onClick={apply}>Apply</Button>
        </div>
      )}

      {!base && <div className="card flex items-center gap-3 px-5 py-8 text-sm text-muted"><Spinner size={14} />Waiting for the camera gateway to come online…</div>}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {CAMERAS.map((c) => {
          const g = gwCam(c.key);
          const on = chosen.includes(c.key);
          const running = !!g?.ai;
          const lv = live[c.id];
          const fresh = !!lv && now - lv.updated < 60e3;
          const stale = g?.snap_age == null || g.snap_age > 30;
          // AI cameras show the Pi's annotated live feed (boxes + "standing, on laptop"...); others the snapshot
          const src = !base ? null : running ? `${base}/ai/${c.key}/video` : g?.has_snap ? `${base}/snap/${c.key}.jpg?t=${tick}` : null;
          return (
            <div key={c.key} className={`card group overflow-hidden transition-shadow duration-200 hover:shadow-md ${on ? "ring-2 ring-accent/60" : ""}`}>
              <button type="button" onClick={() => setOpen(c.key)} className="relative block aspect-video w-full overflow-hidden bg-black" aria-label={`Open ${c.name}`}>
                {src ? (!running && g?.has_snap ? <Snap src={src} alt={c.name} />
                  // eslint-disable-next-line @next/next/no-img-element
                  : <img src={src} alt={c.name} className="absolute inset-0 h-full w-full object-cover" />)
                  : <div className="absolute inset-0 grid place-items-center px-4 text-center text-xs text-white/60">
                      {c.key === "picam" ? "Pi camera is visible when AI is on" : "No picture"}</div>}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/60 to-transparent" />
                <span className="pointer-events-none absolute inset-0 grid place-items-center opacity-0 transition-opacity group-hover:opacity-100">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-medium text-white backdrop-blur"><Icon name="maximize" size={13} />Open</span>
                </span>
                {running && <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm"><Icon name="spark" size={11} />AI live</span>}
                {g?.has_snap && stale && <span className="absolute right-2.5 top-2.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white/85 backdrop-blur">{g?.snap_err ? "offline" : "waiting"}</span>}
                {running && fresh && (
                  <span className="absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur">
                    <Icon name="users" size={11} />{lv.in_cabin} people · {lv.objects} objects</span>)}
              </button>
              <div className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{c.name}</p>
                  <p className="truncate text-xs text-muted">{running && !fresh ? "AI starting…" : c.hint}</p>
                </div>
                <span className="text-xs font-medium text-muted">AI</span>
                <Switch checked={on} disabled={!!applying || !gw || g?.can_ai === false} onChange={() => toggle(c.key)} label={`AI on ${c.name}`} />
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted">
        Snapshots refresh every 5 s. AI runs on the machine that is live (office PC or Raspberry Pi); every extra AI camera
        shares the same processor and slows the others down, so 2 cameras is the sweet spot.
      </p>

      {openCam && (
        <Viewer cam={openCam} base={base} running={!!gwCam(openCam.key)?.ai} hasSnap={!!gwCam(openCam.key)?.has_snap} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function Viewer({ cam, base, running, hasSnap, onClose }: { cam: (typeof CAMERAS)[number]; base: string | null; running: boolean; hasSnap: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<"ai" | "snap">(running ? "ai" : "snap");
  const [t, setT] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const i = setInterval(() => setT((x) => x + 1), 2000);
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => { clearInterval(i); window.removeEventListener("keydown", k); };
  }, [onClose]);
  const src = !base ? null : mode === "ai" && running ? `${base}/ai/${cam.key}/video` : hasSnap ? `${base}/snap/${cam.key}.jpg?t=${t}` : null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={cam.name} onClick={onClose}>
      <div className="card w-full max-w-5xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="flex-1 text-[15px] font-semibold">{cam.name} <span className="font-normal text-muted">· {cam.hint}</span></h2>
          {running && hasSnap && (
            <Segmented label="View" value={mode} onChange={setMode} options={[{ value: "ai", label: "AI view" }, { value: "snap", label: "Snapshot" }]} />
          )}
          <Button size="sm" variant="ghost" icon="maximize" onClick={() => box.current?.requestFullscreen?.().catch(() => {})}>Full screen</Button>
          <Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label="Close" />
        </div>
        <div ref={box} className="relative aspect-video w-full bg-black">
          {src
            // eslint-disable-next-line @next/next/no-img-element
            ? <img key={src.split("?")[0]} src={src} alt={cam.name} className="absolute inset-0 h-full w-full object-contain" />
            : <div className="absolute inset-0 grid place-items-center text-sm text-white/60">No picture available</div>}
        </div>
        {!running && <p className="px-5 py-3 text-xs text-muted">Snapshot view. Turn on AI for this camera to see live analysis.</p>}
      </div>
    </div>
  );
}
