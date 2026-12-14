"use client";
import { useEffect, useState } from "react";
import { useCameras } from "@/lib/cameras";

export type GwCam = {
  key: string; name: string; device: string; ai: boolean; can_ai: boolean;
  snap_age: number | null; snap_err: string | null; has_snap: boolean;
};
export type GwState = { cams: GwCam[]; max_ai: number; mem_free_mb: number };

/** The Pi's NVR gateway: its public address (from its heartbeat) and its camera / AI state, polled every 5 s. */
export function useGateway() {
  const { gateway } = useCameras(20_000);
  const base = gateway?.video_url ?? null;
  const seen = gateway?.last_seen ? new Date(gateway.last_seen).getTime() : 0;
  const [state, setState] = useState<GwState | null>(null);
  const [error, setError] = useState(false);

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
