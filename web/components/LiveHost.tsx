"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { supabase, CAMERAS, GATEWAY_DEVICE } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Icon from "@/components/ui/Icon";

/**
 * Live AI output of one machine: the Raspberry Pi or this office PC.
 * Both run the same camera gateway under the same device id, one at a time; the gateway's heartbeat
 * "source" says which one it is ("nvr-gateway" = Pi, "nvr-gateway-pc" = PC).
 */
export type Host = "pi" | "pc";
const LABEL: Record<Host, { title: string; who: string; engine: string; other: Host }> = {
  pi: { title: "Live Pi", who: "Raspberry Pi", engine: "Raspberry Pi 5 · YOLO11n (PyTorch)", other: "pc" },
  pc: { title: "Live PC", who: "office PC", engine: "Intel i5 PC · YOLO11s pose + office object model (OpenVINO)", other: "pi" },
};

type GwCam = { key: string; name: string; ai: boolean };
type Gw = { cams: GwCam[]; max_ai: number; mem_free_mb: number; temp: number | null };
type Person = { id: number; person_no?: number | null; doing?: string; posture?: string; near?: string[] };
type Live = { device_id: string; in_cabin: number; objects_now: Record<string, number> | null; people: Person[] | null; updated_at: string };

export default function LiveHost({ host }: { host: Host }) {
  const L = LABEL[host];
  const [dev, setDev] = useState<{ video_url: string | null; last_seen: string | null; source: string | null } | null>(null);
  const [gw, setGw] = useState<Gw | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("devices").select("video_url,last_seen,source").eq("id", GATEWAY_DEVICE).maybeSingle();
      setDev(data as typeof dev);
    };
    load();
    const a = setInterval(load, 10e3), b = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(a); clearInterval(b); };
  }, []);

  const active: Host = dev?.source?.endsWith("-pc") ? "pc" : "pi";
  const online = !!dev?.last_seen && now - new Date(dev.last_seen).getTime() < 90e3;
  const mine = online && active === host;
  const base = mine ? dev?.video_url ?? null : null;

  useEffect(() => {
    if (!base) { setGw(null); return; }
    const poll = async () => {
      try {
        const r = await fetch(`${base}/api/cams`, { cache: "no-store" });
        if (r.ok) setGw(await r.json());
      } catch { /* tunnel briefly unreachable: keep the last state */ }
      const { data } = await supabase.from("live_cabin").select("device_id,in_cabin,objects_now,people,updated_at")
        .in("device_id", CAMERAS.map((c) => c.id));
      const m: Record<string, Live> = {};
      for (const x of (data ?? []) as Live[]) m[x.device_id] = x;
      setLive(m);
    };
    poll();
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, [base]);

  const aiCams = (gw?.cams ?? []).filter((c) => c.ai);

  return (
    <div className="space-y-6">
      <PageHeader title={L.title} icon="cpu" eyebrow={mine ? "Live now" : "Standby"}
        description={`Live camera analysis done by the ${L.who}: people, what they are doing, and objects.`}
        meta={<>
          <MetaChip tone={mine ? undefined : "bad"}><Icon name={mine ? "cpu" : "wifiOff"} size={13} />
            {mine ? `${L.who} is running` : `${L.who} is not running`}</MetaChip>
          {mine && <MetaChip><Icon name="spark" size={13} />{L.engine}</MetaChip>}
          {mine && gw && <MetaChip><Icon name="gauge" size={13} />{gw.mem_free_mb} MB free</MetaChip>}
          {mine && gw?.temp != null && <MetaChip tone={gw.temp >= 82 ? "bad" : undefined}><Icon name="thermo" size={13} />{gw.temp} °C</MetaChip>}
        </>} />

      {!dev ? (
        <div className="card grid h-40 place-items-center text-sm text-muted">Loading…</div>
      ) : !mine ? (
        <div className="card space-y-2 px-6 py-6 text-sm">
          <span className="mb-1 grid h-10 w-10 place-items-center rounded-xl bg-subtle text-faint ring-1 ring-line"><Icon name="wifiOff" size={18} /></span>
          <p className="font-medium">The {L.who} is not processing the cameras right now.</p>
          <p className="text-muted">
            {online
              ? <>The cameras are currently being analysed by the {LABEL[L.other].who}. See <Link className="text-accent underline" href={`/live-${L.other}`}>{LABEL[L.other].title}</Link>.</>
              : "No machine is sending camera analysis at the moment."}
          </p>
          <p className="text-xs text-muted">Only one of the two can run at a time, because they share the same camera connections.</p>
        </div>
      ) : aiCams.length === 0 ? (
        <div className="card px-5 py-6 text-sm text-muted">
          AI is off on every camera. Turn it on for a camera in <Link className="text-accent underline" href="/cameras">All cameras</Link>.
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {aiCams.map((c) => {
            const cam = CAMERAS.find((x) => x.key === c.key);
            const lv = cam ? live[cam.id] : undefined;
            const fresh = !!lv && now - new Date(lv.updated_at).getTime() < 60e3;
            const objs = Object.entries(lv?.objects_now ?? {}).sort((a, b) => b[1] - a[1]);
            return (
              <div key={c.key} className="card overflow-hidden">
                <div className="relative aspect-video w-full overflow-hidden bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`${base}/ai/${c.key}/video`} alt={`${c.name}, live AI view`} className="absolute inset-0 h-full w-full object-contain" />
                  <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />LIVE · {host.toUpperCase()}</span>
                </div>
                <div className="space-y-4 p-5">
                  <div className="flex items-center gap-3">
                    <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{c.name}</h2>
                    {fresh ? <>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-2.5 py-1 text-xs font-semibold text-accent"><Icon name="users" size={12} />{lv!.in_cabin} people</span>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 text-xs font-medium text-muted ring-1 ring-line"><Icon name="box" size={12} />{objs.reduce((a, [, n]) => a + n, 0)} objects</span>
                    </> : <span className="text-xs text-muted">waiting for data…</span>}
                  </div>
                  {fresh && (lv!.people ?? []).length > 0 && (
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {(lv!.people ?? []).slice(0, 10).map((p) => (
                        <li key={p.id} className="flex items-center gap-2.5 rounded-xl bg-subtle/50 px-2.5 py-2 ring-1 ring-line">
                          <span className="num grid h-7 w-7 shrink-0 place-items-center rounded-full bg-panel text-xs font-semibold ring-1 ring-line">{p.person_no ?? "·"}</span>
                          <span className="min-w-0">
                            <span className="block text-[13px] font-medium leading-tight">{p.person_no ? `Person ${p.person_no}` : "New person"}</span>
                            <span className="block truncate text-xs text-muted">{p.doing || p.posture || "—"}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {fresh && objs.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 border-t border-line pt-3">
                      {objs.map(([k, n]) => (
                        <span key={k} className="inline-flex items-center gap-1 rounded-full bg-subtle px-2.5 py-0.5 text-xs ring-1 ring-line">{k}<span className="num font-semibold text-muted">×{n}</span></span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
