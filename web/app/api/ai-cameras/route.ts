import { NextRequest, NextResponse } from "next/server";
import { CAMERAS, GATEWAY_DEVICE, MAX_AI } from "@/lib/supabase";
import { adminClient } from "@/lib/server";

export const dynamic = "force-dynamic";

// POST /api/ai-cameras {"cams": ["ch05", "ch12"]} -> the Pi gateway starts AI on exactly these cameras (max MAX_AI).
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  const valid = new Set(CAMERAS.map((c) => c.key));
  const cams: string[] = Array.isArray(b?.cams) ? [...new Set<string>(b.cams.map(String))].filter((k) => valid.has(k)) : [];
  if (cams.length > MAX_AI) return NextResponse.json({ error: `at most ${MAX_AI} cameras can be processed at once` }, { status: 400 });
  const db = adminClient();
  // a newer choice replaces any older one the Pi has not picked up yet
  await db.from("commands").update({ status: "failed", result: { error: "replaced by a newer selection" }, finished_at: new Date().toISOString() })
    .eq("device_id", GATEWAY_DEVICE).eq("kind", "ai_select").eq("status", "pending");
  const { data, error } = await db.from("commands").insert({ device_id: GATEWAY_DEVICE, kind: "ai_select", params: { cams } })
    .select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, id: data.id, cams });
}
