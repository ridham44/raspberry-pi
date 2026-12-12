"use client";
import Link from "next/link";
import { usePrefs } from "@/lib/prefs";
import { useEffect, useState } from "react";
import { supabase, CAMERAS, GATEWAY_DEVICE } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader";
import { MetaChip } from "@/components/StatusPill";
import Icon from "@/components/ui/Icon";

/** Live analysis: every camera the AI is analysing right now (whatever PC on the site runs it). */
type GwCam = { key: string; name: string; ai: boolean };
type Gw = { cams: GwCam[]; max_ai: number; mem_free_mb: number };
type Person = { id: number; person_no?: number | null; name?: string | null; doing?: string; posture?: string; near?: string[] };
type Live = { device_id: string; in_cabin: number; objects_now: Record<string, number> | null; people: Person[] | null; updated_at: string };

export default function LiveAnalysis() {
  const { t } = usePrefs();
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

  const online = !!dev?.last_seen && now - new Date(dev.last_seen).getTime() < 90e3;
  const mine = online;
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
      <PageHeader title={t("liveAnalysis")} icon="activity" eyebrow={mine ? t("liveNow") : t("standby")}
        description={t("liveDesc")}
        meta={<>
          <MetaChip tone={mine ? undefined : "bad"}><Icon name={mine ? "cpu" : "wifiOff"} size={13} />
            {mine ? t("systemRunning") : t("systemStopped")}</MetaChip>
          {mine && gw && <MetaChip><Icon name="eye" size={13} />{t("aiOnCams")}: {aiCams.length ? aiCams.map((c) => c.name).join(", ") : t("noneOn")}</MetaChip>}
        </>} />

      {!dev ? (
        <div className="card grid h-40 place-items-center text-sm text-muted">{t("loading")}</div>
      ) : !mine ? (
        <div className="card space-y-2 px-6 py-6 text-sm">
          <span className="mb-1 grid h-10 w-10 place-items-center rounded-xl bg-subtle text-faint ring-1 ring-line"><Icon name="wifiOff" size={18} /></span>
          <p className="font-medium">{t("notProcessing")}</p>
          <p className="text-muted">{t("notProcessingSub")}</p>
        </div>
      ) : aiCams.length === 0 ? (
        <div className="card px-5 py-6 text-sm text-muted">
          {t("aiOff")} <Link className="text-accent underline" href="/cameras">{t("cameras")}</Link>.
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
                  <img src={`${base}/ai/${c.key}/video`} alt={c.name} className="absolute inset-0 h-full w-full object-contain" />
                  <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />{t("live")}</span>
                </div>
                <div className="space-y-4 p-5">
                  <div className="flex items-center gap-3">
                    <h2 className="flex-1 text-[15px] font-semibold tracking-tight">{c.name}</h2>
                    {fresh ? <>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-2.5 py-1 text-xs font-semibold text-accent"><Icon name="users" size={12} />{Math.round(lv!.in_cabin)} {t("people")}</span>
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 text-xs font-medium text-muted ring-1 ring-line"><Icon name="box" size={12} />{objs.reduce((a, [, n]) => a + n, 0)} {t("objects")}</span>
                    </> : <span className="text-xs text-muted">{t("waitingData")}</span>}
                  </div>
                  {fresh && (lv!.people ?? []).length > 0 && (
                    <ul className="grid gap-1.5 sm:grid-cols-2">
                      {(lv!.people ?? []).slice(0, 10).map((p) => (
                        <li key={p.id} className="flex items-center gap-2.5 rounded-xl bg-subtle/50 px-2.5 py-2 ring-1 ring-line">
                          <span className="num grid h-7 w-7 shrink-0 place-items-center rounded-full bg-panel text-xs font-semibold ring-1 ring-line">{p.person_no ?? "·"}</span>
                          <span className="min-w-0">
                            <span className="block truncate text-[13px] font-medium leading-tight">{p.name ?? (p.person_no ? `${t("person")} ${p.person_no}` : t("newPerson"))}</span>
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
