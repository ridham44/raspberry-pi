"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase, CAMERAS, DEVICE, setCamera } from "@/lib/supabase";
import { useGateway } from "@/lib/gateway";
import Icon from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";

type Live = { in_cabin: number; objects: number; fps: number | null; updated: number };

/** One analysed feed (MJPEG through the Pi gateway); retries by itself if the stream drops. */
function Feed({ src, name }: { src: string; name: string }) {
  const [k, setK] = useState(0);
  const [state, setState] = useState<"loading" | "ok" | "fail">("loading");
  useEffect(() => {
    if (state !== "fail") return;
    const t = setTimeout(() => { setK((x) => x + 1); setState("loading"); }, 4000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={k} src={`${src}?k=${k}`} alt={`${name} live AI view`} onLoad={() => setState("ok")} onError={() => setState("fail")}
        className={`absolute inset-0 h-full w-full object-contain transition-opacity ${state === "ok" ? "opacity-100" : "opacity-0"}`} />
      {state !== "ok" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-white/70">
          <Spinner size={18} />{state === "fail" ? "Reconnecting…" : "Starting AI view…"}
        </div>
      )}
      {state === "ok" && (
        <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-0.5 text-[11px] font-semibold tracking-wider text-white">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />LIVE
        </span>
      )}
    </>
  );
}

/** Every camera with AI switched on (chosen on the All cameras page), side by side. Click one for its details. */
export default function AiCameras() {
  const { base, state, online } = useGateway();
  const [live, setLive] = useState<Record<string, Live>>({});
  const [now, setNow] = useState(Date.now());
  const ai = (state?.cams ?? []).filter((c) => c.ai);
  const aiKeys = ai.map((c) => c.key).join(",");

  useEffect(() => {
    const ids = CAMERAS.filter((c) => aiKeys.split(",").includes(c.key)).map((c) => c.id);
    if (!ids.length) return;
    const load = async () => {
      const [c, d] = await Promise.all([
        supabase.from("live_cabin").select("device_id,in_cabin,objects_now,updated_at").in("device_id", ids),
        supabase.from("devices").select("id,fps").in("id", ids),
      ]);
      const fps = Object.fromEntries(((d.data ?? []) as { id: string; fps: number | null }[]).map((x) => [x.id, x.fps]));
      const m: Record<string, Live> = {};
      for (const x of (c.data ?? []) as { device_id: string; in_cabin: number; objects_now: Record<string, number> | null; updated_at: string }[])
        m[x.device_id] = { in_cabin: x.in_cabin, fps: fps[x.device_id] ?? null, updated: new Date(x.updated_at).getTime(),
          objects: Object.values(x.objects_now ?? {}).reduce((a, b) => a + b, 0) };
      setLive(m);
    };
    load();
    const t = setInterval(load, 5000), n = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); clearInterval(n); };
  }, [aiKeys]);

  const cols = ai.length <= 1 ? "" : "md:grid-cols-2";

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
        <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-subtle text-accent"><Icon name="spark" size={16} /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-tight">AI cameras {ai.length > 0 && <span className="text-muted">· {ai.length}</span>}</h2>
          <p className="text-[13px] text-muted">Cameras being processed right now. Click one to see its details below.</p>
        </div>
        <Link href="/cameras" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-muted hover:bg-subtle hover:text-fg">
          <Icon name="grid" size={14} />Choose cameras
        </Link>
      </div>

      {!base || (!state && !online) ? (
        <div className="mx-5 mb-5 flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-subtle/60 px-4 py-6 text-sm text-muted">
          {!base ? <><Icon name="wifiOff" size={18} className="text-faint" />Camera gateway offline. Feeds appear when the Pi is back.</>
            : <><Spinner size={16} />Connecting to the Pi…</>}
        </div>
      ) : ai.length === 0 ? (
        <div className="mx-5 mb-5 rounded-xl border border-dashed border-line-strong bg-subtle/60 px-4 py-6 text-sm text-muted">
          No camera has AI switched on. <Link href="/cameras" className="font-medium text-accent hover:underline">Pick up to 4 on All cameras</Link>.
        </div>
      ) : (
        <div className={`grid gap-4 px-5 pb-5 ${cols}`}>
          {ai.map((g) => {
            const cam = CAMERAS.find((c) => c.key === g.key);
            if (!cam) return null;
            const lv = live[cam.id];
            const fresh = !!lv && now - lv.updated < 60e3;
            const sel = cam.id === DEVICE;
            return (
              <div key={g.key} className={`overflow-hidden rounded-xl ring-1 ${sel ? "ring-2 ring-accent" : "ring-line"}`}>
                <button type="button" onClick={() => !sel && setCamera(cam.id, "/")} title={sel ? "Details shown below" : `Show ${cam.name} details`}
                  className="relative block aspect-[11/9] w-full bg-black">
                  <Feed src={`${base}/ai/${g.key}/video`} name={cam.name} />
                </button>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-subtle/60 px-3.5 py-2.5 text-[13px]">
                  <span className="font-semibold">{cam.name}</span>
                  {sel && <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">details below</span>}
                  <span className="ml-auto flex items-center gap-3 text-muted">
                    {fresh ? <>
                      <span className="num flex items-center gap-1"><Icon name="users" size={13} />{lv.in_cabin}</span>
                      <span className="num flex items-center gap-1"><Icon name="box" size={13} />{lv.objects}</span>
                      {lv.fps != null && <span className="num flex items-center gap-1"><Icon name="gauge" size={13} />{lv.fps} fps</span>}
                    </> : <span>waiting for data…</span>}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
