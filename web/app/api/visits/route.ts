import { NextRequest, NextResponse } from "next/server";
import { supabase, DEVICE } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// GET /api/visits?status=inside|completed&limit=50
export async function GET(req: NextRequest) {
  const status = req.nextUrl.searchParams.get("status");
  const limit = Math.min(500, Number(req.nextUrl.searchParams.get("limit") ?? 50));
  let q = supabase.from("visits").select("*").eq("device_id", DEVICE).order("in_time", { ascending: false }).limit(limit);
  if (status === "inside" || status === "completed") q = q.eq("status", status);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const now = Date.now();
  return NextResponse.json(data.map((v) => ({ ...v,
    duration_s: v.duration_s ?? Math.round((now - new Date(v.in_time).getTime()) / 1000) })));
}
