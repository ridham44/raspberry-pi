import { NextRequest, NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// GET /api/count/history?range=day (default, last 30 days) | hour (today, or ?date=YYYY-MM-DD)
export async function GET(req: NextRequest) {
  const range = req.nextUrl.searchParams.get("range") ?? "day";
  if (range === "hour") {
    const date = req.nextUrl.searchParams.get("date") ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const { data, error } = await supabase.from("hourly_stats").select("hour,ins,outs").eq("device_id", DEVICE)
      .gte("hour", `${date}T00:00:00`).lt("hour", `${date}T23:59:59`).order("hour");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ range, date, timezone: "Asia/Kolkata", data });
  }
  const { data, error } = await supabase.from("daily_stats").select("day,ins,outs,visits,avg_duration_s")
    .eq("device_id", DEVICE).order("day", { ascending: false }).limit(30);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ range: "day", timezone: "Asia/Kolkata", data });
}
