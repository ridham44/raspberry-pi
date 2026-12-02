import { NextRequest, NextResponse } from "next/server";
import { DEVICE } from "@/lib/supabase";
import { adminClient } from "@/lib/server";

// POST /api/correction  {"delta": 1 | -1, "pin": "...", "reason": "..."}
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || (body.delta !== 1 && body.delta !== -1))
    return NextResponse.json({ error: "delta must be 1 or -1" }, { status: 400 });
  if (!process.env.ADMIN_PIN || body.pin !== process.env.ADMIN_PIN)
    return NextResponse.json({ error: "wrong PIN" }, { status: 401 });
  const { data, error } = await adminClient().from("corrections")
    .insert({ device_id: DEVICE, delta: body.delta, reason: String(body.reason ?? "").slice(0, 200) })
    .select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, correction: data });
}
