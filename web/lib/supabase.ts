import { createClient } from "@supabase/supabase-js";

// Browser + server read-only client (public anon key; tables are read-only via RLS).
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

/** Cameras on the Pi. Each one is its own device in Supabase (own live data, visits, history and video link). */
/** `key` = the Pi gateway's name for the camera (snapshots, AI selection); `id` = its Supabase device. */
export const CAMERAS: { key: string; id: string; name: string; hint: string }[] = [
  { key: "ch01", id: "nvr-ch01", name: "Staircase", hint: "NVR channel 1" },
  { key: "ch02", id: "nvr-ch02", name: "Operation", hint: "NVR channel 2" },
  { key: "ch03", id: "nvr-ch03", name: "Hall 2", hint: "NVR channel 3" },
  { key: "ch04", id: "nvr-ch04", name: "Hall 1", hint: "NVR channel 4" },
  { key: "ch05", id: "nvr-ch05", name: "Main entry", hint: "NVR channel 5" },
  { key: "ch07", id: "nvr-ch07", name: "Conference", hint: "NVR channel 7" },
  { key: "ch08", id: "nvr-ch08", name: "Development", hint: "NVR channel 8" },
  { key: "ch09", id: "nvr-ch09", name: "Kitchen", hint: "NVR channel 9" },
  { key: "ch10", id: "nvr-ch10", name: "Corridor", hint: "NVR channel 10" },
  { key: "ch11", id: "nvr-ch11", name: "Development (view 2)", hint: "NVR channel 11 · second view of Development" },
  { key: "picam", id: "work24rspi-picam", name: "Pi camera", hint: "Raspberry Pi ribbon camera" },
];
/** The Pi's NVR gateway: serves every camera's snapshot and runs the AI selection. */
export const GATEWAY_DEVICE = "work24rspi-nvr";
export const MAX_AI = 4;
const CAM_KEY = "netraiq-cam";
/** Camera shown when none was picked yet. (Cabin and Server room cameras are not used.) */
const DEFAULT_CAMERA = "nvr-ch08";

/** Selected camera: ?cam=<id> in the link, else the last choice in this browser, else the CCTV camera.
 *  On the server (and during the first render) it is always the default camera. */
function pickDevice(): string {
  const fallback = DEFAULT_CAMERA;
  if (typeof window === "undefined") return fallback;
  try {
    const q = new URLSearchParams(window.location.search).get("cam");
    if (q && CAMERAS.some((c) => c.id === q)) { window.localStorage.setItem(CAM_KEY, q); return q; }
    const saved = window.localStorage.getItem(CAM_KEY);
    if (saved && CAMERAS.some((c) => c.id === saved)) return saved;
  } catch { /* storage blocked: use the default camera */ }
  return fallback;
}

export const DEVICE = pickDevice();

/** Switch camera: remembered in this browser, then the page reloads so every query uses the new device. */
export function setCamera(id: string, path?: string) {
  try { window.localStorage.setItem(CAM_KEY, id); } catch { /* ignore */ }
  const u = new URL(window.location.href);
  u.searchParams.delete("cam");
  if (path) u.pathname = path;
  window.location.href = u.toString();
}

export type Door = { name: string; in: number; out: number };
export type Live = {
  device_id: string; inside: number; total_in: number; total_out: number;
  tracking: number; doors: Door[]; objects: Record<string, number>; updated_at: string;
};
export type Device = {
  id: string; name: string; last_seen: string | null; online: boolean; fps: number | null;
  cpu_temp: number | null; source: string | null; error: string | null; video_url: string | null;
};
export type Visit = {
  id: number; track_id: number | null; door_in: string | null; door_out: string | null;
  in_time: string; out_time: string | null; duration_s: number | null; status: "inside" | "completed";
  source?: string; doing?: string | null; attention?: string | null; person_no?: number | null;
  gender?: { label: string; conf: number | null } | null;
  clothing?: { upper?: Garment; lower?: Garment } | null;
};

export type Colours = { list: { name: string; share: number }[]; reliability: number };
export type Garment = { type: string; sleeves?: string; conf: number; colours: Colours };
export type PersonCard = {
  id: number; minutes: number; doing: string; posture: string; attention: string; drowsy: boolean;
  talking: boolean; gesture: string; near: string[]; action: string; seen_ago?: number;
  ppe: { item: string; state: string; conf: number | null }[];
  clothing: { upper?: Garment; lower?: Garment } | null; clothing_text: string;
  gender_estimate: { label: string; conf: number | null; checks: number } | null;
  identifying?: boolean; person_no?: number; entries?: number; done_s?: number;
  session_in?: string | null; sessions?: [string, string | null][];
  idle?: boolean; still_s?: number;
};
export type PersonDay = {
  person_no: number; entries: number; total_s: number; first_in: string; last_out: string | null;
  inside: boolean; current_in: string | null; sessions: { in: string; out: string | null; s: number | null }[];
};
export type Cabin = {
  device_id: string; in_cabin: number; visitors_today: number; peak_today: number;
  objects_now: Record<string, number>; objects_unique: Record<string, number>; people: PersonCard[];
  system: { mode?: string; heat?: string; temp?: number; fps?: number; camera_error?: string | null };
  updated_at: string;
};
export type ObjectEvent = {
  id: number; label: string; track_key: string; in_time: string; out_time: string | null;
  duration_s: number | null; status: "in_view" | "gone";
};
