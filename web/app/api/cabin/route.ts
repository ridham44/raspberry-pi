import { NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// GET /api/cabin -> people cards, objects now / unique today, in cabin, visitors, peak
export async function GET() {
  const { data, error } = await supabase.from("live_cabin").select("*").eq("device_id", DEVICE).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "no data from cabin monitor yet" }, { status: 404 });
  const age_s = Math.round((Date.now() - new Date(data.updated_at).getTime()) / 1000);
  return NextResponse.json({ ...data, age_s, live: age_s < 120 });
}
