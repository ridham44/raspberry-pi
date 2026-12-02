import { NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";
import { istDayStartUtc } from "@/lib/server";

export const dynamic = "force-dynamic";

// GET /api/tables -> each table's live state (+ seats, meals) and today's table log
export async function GET() {
  const [t, e, d] = await Promise.all([
    supabase.from("live_tables").select("table_id,data,updated_at").eq("device_id", DEVICE).order("table_id"),
    supabase.from("table_events").select("table_id,ts,kind,from_state,to_state,prev_duration_s,notes,food_items,person_count")
      .eq("device_id", DEVICE).gte("ts", istDayStartUtc()).order("ts", { ascending: false }).limit(300),
    supabase.from("devices").select("last_seen").eq("id", DEVICE).maybeSingle(),
  ]);
  if (t.error) return NextResponse.json({ error: t.error.message }, { status: 500 });
  const last = Math.max(d.data?.last_seen ? new Date(d.data.last_seen).getTime() : 0,
    ...(t.data ?? []).map((r) => new Date(r.updated_at).getTime()));
  const online = last > 0 && Date.now() - last < 45e3;
  return NextResponse.json({
    online, last_seen: last ? new Date(last).toISOString() : null,
    tables: (t.data ?? []).map((r) => ({ ...r.data, updated_at: r.updated_at, state: online ? r.data.state : "SCENE_UNCERTAIN",
      camera_offline: !online })),
    events: e.data ?? [],
  });
}
