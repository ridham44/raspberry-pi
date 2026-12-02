import { NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";
import { istDayStartUtc } from "@/lib/server";

export const dynamic = "force-dynamic";

// GET /api/count -> live counts (with today's manual corrections applied to "inside")
export async function GET() {
  const [l, c] = await Promise.all([
    supabase.from("live_state").select("*").eq("device_id", DEVICE).maybeSingle(),
    supabase.from("corrections").select("delta").eq("device_id", DEVICE).gte("ts", istDayStartUtc()),
  ]);
  if (l.error) return NextResponse.json({ error: l.error.message }, { status: 500 });
  if (!l.data) return NextResponse.json({ error: "no data from device yet" }, { status: 404 });
  const corr = (c.data ?? []).reduce((a: number, r: { delta: number }) => a + r.delta, 0);
  return NextResponse.json({ ...l.data, inside_raw: l.data.inside, correction: corr,
    inside: Math.max(0, l.data.inside + corr) });
}
