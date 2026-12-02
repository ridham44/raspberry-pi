"use client";
import { useEffect, useRef, useState } from "react";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";

// Live MJPEG stream from the Pi (through the Cloudflare tunnel).
// Never disappears on a short hiccup: on an error it shows "reconnecting…" and retries every few seconds,
// and it follows a new tunnel address automatically.
export default function LiveVideo({ url, online, title = "Live camera", note, path = "/video", maxWidth = "", aspect = "4 / 3" }: {
  url: string | null | undefined; online: boolean; title?: string; note?: string; path?: string; maxWidth?: string; aspect?: string;
}) {
  const [show, setShow] = useState(true);
  const [key, setKey] = useState(0);
  const [failing, setFailing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => { setKey((k) => k + 1); setFailing(false); setLoaded(false); }, [url]);   // new tunnel address
  useEffect(() => { if (online && failing) setKey((k) => k + 1); }, [online, failing]);     // Pi back: retry now
  useEffect(() => {                                                                          // keep retrying while failing
    if (!failing || !show) return;
    const t = setTimeout(() => setKey((k) => k + 1), 4000);
    return () => clearTimeout(t);
  }, [failing, show, key]);

  const reconnect = () => { setFailing(false); setLoaded(false); setKey((k) => k + 1); };
  const fullscreen = () => { frame.current?.requestFullscreen?.().catch(() => {}); };

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
        <div className="flex min-w-0 flex-[1_1_14rem] items-center gap-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-subtle text-muted">
            <Icon name="camera" size={16} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
            {note && <p className="truncate text-[13px] text-muted">{note}</p>}
          </div>
        </div>
        <div className="flex gap-1.5">
          {show && url && <>
            <Button variant="ghost" size="sm" icon="refresh" onClick={reconnect} title="Reconnect the stream">Reconnect</Button>
            <Button variant="ghost" size="sm" icon="maximize" onClick={fullscreen} title="Full screen" disabled={!loaded}
              className="hidden sm:inline-flex">Full screen</Button>
          </>}
          <Button variant="outline" size="sm" icon={show ? "eyeOff" : "eye"} onClick={() => setShow((v) => !v)}>
            {show ? "Hide" : "Show"} video
          </Button>
        </div>
      </div>
      {show && (!url
        ? (
          <div className="mx-5 mb-5 flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-subtle/60 px-4 py-6 text-sm text-muted">
            <Icon name="wifiOff" size={18} className="text-faint" />
            No video link yet. The Pi sends it when its tunnel starts.
          </div>
        ) : (
          <div className="px-5 pb-5">
            <div ref={frame} className={`relative w-full ${maxWidth} mx-auto overflow-hidden rounded-xl bg-black ring-1 ring-line`}
              style={{ aspectRatio: aspect }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img key={key} src={`${url}${path}?k=${key}`} alt={title}
                onLoad={() => { setLoaded(true); setFailing(false); }}
                onError={() => { setFailing(true); setLoaded(false); }}
                className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`} />
              {loaded && !failing && (
                <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-[11px] font-semibold tracking-wider text-white backdrop-blur-sm">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />LIVE
                </span>
              )}
              {failing ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 px-6 text-center text-sm text-white/90">
                  {!online ? <Icon name="wifiOff" size={22} className="text-white/60" /> : <Spinner size={20} className="text-white/70" />}
                  {!online ? "Pi offline. The video comes back by itself when it is on again." : "Reconnecting to the camera…"}
                </div>
              ) : !loaded && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-white/70">
                  <Spinner size={20} />Connecting to the camera…
                </div>
              )}
            </div>
          </div>
        ))}
    </div>
  );
}
