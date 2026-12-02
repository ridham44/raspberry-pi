import { createClient } from "@supabase/supabase-js";

// Browser + server read-only client (public anon key; tables are read-only via RLS).
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

export const DEVICE = process.env.NEXT_PUBLIC_DEVICE_ID || "work24rspi";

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
