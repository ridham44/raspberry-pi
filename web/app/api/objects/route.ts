import { NextRequest, NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";
import { istDayStartUtc } from "@/lib/server";

export const dynamic = "force-dynamic";

// GET /api/objects?label=chair -> today's object in/out log (newest first)
export async function GET(req: NextRequest) {
  const label = req.nextUrl.searchParams.get("label");
  let q = supabase.from("object_events").select("label,track_key,in_time,out_time,duration_s,status")
    .eq("device_id", DEVICE).gte("in_time", istDayStartUtc()).order("in_time", { ascending: false }).limit(500);
  if (label) q = q.eq("label", label);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
