import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/server";

export const dynamic = "force-dynamic";
const BUCKET = "ai-reports";

async function readJson(path: string) {
  const { data, error } = await adminClient().storage.from(BUCKET).download(path);
  if (error || !data) return null;
  try { return JSON.parse(await data.text()); } catch { return null; }
}

// GET /api/ai-reports            -> {reports: [...index], status, pending}
// GET /api/ai-reports?id=<id>    -> the full report
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    if (!/^[\w-]{6,40}$/.test(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
    const rep = await readJson(`reports/${id}.json`);
    return rep ? NextResponse.json(rep) : NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const [index, status, today, days, pending] = await Promise.all([
    readJson("index.json"), readJson("status.json"), readJson("today.json"), readJson("days.json"),
    adminClient().storage.from(BUCKET).list("requests", { limit: 20 }).then((r) => (r.data ?? []).filter((o) => o.name.endsWith(".json")).length),
  ]);
  return NextResponse.json({ reports: index ?? [], status, today, days: days ?? {}, pending });
}

// POST /api/ai-reports {"window": "30m" | "today" | "lunch" | "conference"} -> asks the PC to generate a report now ("30m" = the latest period, now the last hour)
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  if (typeof b?.translate === "string") {                      // Gujarati version of one report
    if (!/^[\w-]{6,40}$/.test(b.translate)) return NextResponse.json({ error: "bad id" }, { status: 400 });
    const { error } = await adminClient().storage.from(BUCKET).upload(`requests/tr-${b.translate}.json`,
      JSON.stringify({ type: "translate", id: b.translate }), { contentType: "application/json", upsert: true });
    return error ? NextResponse.json({ error: error.message }, { status: 500 }) : NextResponse.json({ ok: true });
  }
  const window = b?.window === "today" ? "today" : b?.window === "lunch" ? "lunch" : b?.window === "conference" ? "conference" : "30m";
  const name = `requests/${Date.now()}.json`;
  const { error } = await adminClient().storage.from(BUCKET)
    .upload(name, JSON.stringify({ window, at: new Date().toISOString() }), { contentType: "application/json", upsert: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, window });
}
