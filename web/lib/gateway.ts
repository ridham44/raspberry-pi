"use client";
import { useEffect, useState } from "react";
import { supabase, GATEWAY_DEVICE } from "@/lib/supabase";

export type GwCam = {
  key: string; name: string; device: string; ai: boolean; can_ai: boolean;
  snap_age: number | null; snap_err: string | null; has_snap: boolean;
};
export type GwState = { cams: GwCam[]; max_ai: number; mem_free_mb: number; temp: number | null };

/** The Pi's NVR gateway: its public address (from its heartbeat) and its camera / AI state, polled every 5 s. */
export function useGateway() {
  const [base, setBase] = useState<string | null>(null);
  const [seen, setSeen] = useState(0);
  const [state, setState] = useState<GwState | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("devices").select("video_url,last_seen").eq("id", GATEWAY_DEVICE).maybeSingle();
      const d = data as { video_url: string | null; last_seen: string | null } | null;
      setBase(d?.video_url ?? null);
      setSeen(d?.last_seen ? new Date(d.last_seen).getTime() : 0);
    };
    load();
    const t = setInterval(load, 20e3);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!base) return;
    let stop = false;
    const poll = async () => {
      try {
        const r = await fetch(`${base}/api/cams`, { cache: "no-store" });
        if (!r.ok) throw new Error();
        const j = (await r.json()) as GwState;
        if (!stop) { setState(j); setError(false); }
      } catch { if (!stop) setError(true); }
    };
    poll();
    const t = setInterval(poll, 5000);
    return () => { stop = true; clearInterval(t); };
  }, [base]);

  return { base, seen, state, error, online: !!base && !error && Date.now() - seen < 90e3 };
}
