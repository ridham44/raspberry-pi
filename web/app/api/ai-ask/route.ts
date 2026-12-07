import { NextRequest, NextResponse } from "next/server";
import { adminClient } from "@/lib/server";

export const dynamic = "force-dynamic";
const BUCKET = "ai-reports";

// GET /api/ai-ask -> recent questions and answers (newest first)
export async function GET() {
  const { data } = await adminClient().storage.from(BUCKET).download("qa.json");
  let qa: unknown[] = [];
  if (data) { try { qa = JSON.parse(await data.text()); } catch { /* empty */ } }
  return NextResponse.json({ qa });
}

// POST /api/ai-ask {"question": "..."} -> the PC answers from the camera data within ~30 s
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  const question = String(b?.question ?? "").trim().slice(0, 500);
  if (question.length < 3) return NextResponse.json({ error: "Please type a question." }, { status: 400 });
  const id = `q${Date.now()}`;
  const { error } = await adminClient().storage.from(BUCKET)
    .upload(`requests/${id}.json`, JSON.stringify({ type: "ask", id, question, lang: b?.lang === "gu" ? "gu" : "en", at: new Date().toISOString() }),
      { contentType: "application/json", upsert: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, id });
}
