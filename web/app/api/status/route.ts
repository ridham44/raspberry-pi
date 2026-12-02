import { NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// GET /api/status -> device health (online = data in the last 45 seconds)
export async function GET() {
  const { data, error } = await supabase.from("devices")
    .select("id,name,last_seen,fps,cpu_temp,source,error,video_url").eq("id", DEVICE).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "device not found" }, { status: 404 });
  const online = !!data.last_seen && Date.now() - new Date(data.last_seen).getTime() < 45e3;
  return NextResponse.json({ ...data, online });
}
