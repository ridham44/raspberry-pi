import { NextRequest, NextResponse } from "next/server";
import { DEVICE } from "@/lib/supabase";
import { adminClient } from "@/lib/server";

// POST /api/record {"seconds": 120} -> asks the Pi to record a test video (one at a time)
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  const seconds = Math.min(600, Math.max(10, Number(b?.seconds) || 120));
  const db = adminClient();
  const busy = await db.from("commands").select("id").eq("device_id", DEVICE).in("status", ["pending", "running"]).limit(1);
  if (busy.data?.length) return NextResponse.json({ error: "a recording is already running" }, { status: 409 });
  const { data, error } = await db.from("commands").insert({ device_id: DEVICE, kind: "record", params: { seconds, fps: 8 } })
    .select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, command: data });
}
