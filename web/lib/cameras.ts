"use client";
// The logged-in company's own cameras and gateway, from GET /api/cameras (the browser never reads the database).
import { useCallback, useEffect, useState } from "react";

export type CamLive = { in_cabin: number; objects_now: Record<string, number> | null; updated_at: string };
export type CamInfo = { key: string; id: string; name: string; hint: string; last_seen: string | null; live: CamLive | null };
export type GatewayInfo = { video_url: string | null; last_seen: string | null; source: string | null };
export const MAX_AI_DEFAULT = 4;

/** Polls /api/cameras. `ready` = the first answer has arrived (before that `cameras` is empty). */
export function useCameras(everyMs = 20_000) {
  const [state, setState] = useState<{ cameras: CamInfo[]; gateway: GatewayInfo | null; maxAi: number; ready: boolean }>(
    { cameras: [], gateway: null, maxAi: MAX_AI_DEFAULT, ready: false });
  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/cameras", { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json() as { gateway: GatewayInfo | null; max_ai: number; cameras: (Omit<CamInfo, "hint">)[] };
      setState({ gateway: j.gateway, maxAi: j.max_ai, ready: true,
        cameras: j.cameras.map((c) => ({ ...c, hint: `NVR channel ${c.key.slice(2)}` })) });
    } catch { /* offline: keep the last answer */ }
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, everyMs);
    return () => clearInterval(t);
  }, [refresh, everyMs]);
  return { ...state, refresh };
}
