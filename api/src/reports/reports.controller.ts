import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import { SupabaseService, fail } from "../common/supabase.service";

const BUCKET = "ai-reports";

/** AI reports and questions, kept in Supabase storage by the office PC (ported from web/app/api/{ai-reports,ai-ask}). */
@Controller()
export class ReportsController {
  constructor(private readonly sb: SupabaseService) {}

  private async readJson(path: string): Promise<unknown> {
    const { data, error } = await this.sb.admin.storage.from(BUCKET).download(path);
    if (error || !data) return null;
    try { return JSON.parse(await data.text()); } catch { return null; }
  }

  private async put(path: string, body: unknown) {
    const { error } = await this.sb.admin.storage.from(BUCKET)
      .upload(path, JSON.stringify(body), { contentType: "application/json", upsert: true });
    if (error) fail(error.message);
  }

  // GET /api/ai-reports -> {reports: [...index], status, today, days, pending};  GET /api/ai-reports?id=<id> -> the full report
  @Get("ai-reports")
  async list(@Query("id") id?: string) {
    if (id) {
      if (!/^[\w-]{6,40}$/.test(id)) fail("bad id", 400);
      const rep = await this.readJson(`reports/${id}.json`);
      if (!rep) fail("not found", 404);
      return rep;
    }
    const [index, status, today, days, pending] = await Promise.all([
      this.readJson("index.json"), this.readJson("status.json"), this.readJson("today.json"), this.readJson("days.json"),
      this.sb.admin.storage.from(BUCKET).list("requests", { limit: 20 })
        .then((r) => (r.data ?? []).filter((o) => o.name.endsWith(".json")).length),
    ]);
    return { reports: index ?? [], status, today, days: days ?? {}, pending };
  }

  // POST /api/ai-reports {"window": "30m" | "today" | "lunch" | "conference"} -> asks the PC to make a report now
  //                      {"translate": "<id>"}                              -> asks for the Gujarati version of one report
  @Post("ai-reports")
  @HttpCode(200)
  async request(@Body() b: { window?: unknown; translate?: unknown }) {
    if (typeof b?.translate === "string") {
      if (!/^[\w-]{6,40}$/.test(b.translate)) fail("bad id", 400);
      await this.put(`requests/tr-${b.translate}.json`, { type: "translate", id: b.translate });
      return { ok: true };
    }
    const window = ["today", "lunch", "conference"].includes(String(b?.window)) ? String(b.window) : "30m";
    await this.put(`requests/${Date.now()}.json`, { window, at: new Date().toISOString() });
    return { ok: true, window };
  }

  // GET /api/ai-ask -> recent questions and answers (newest first)
  @Get("ai-ask")
  async questions() {
    const qa = await this.readJson("qa.json");
    return { qa: Array.isArray(qa) ? qa : [] };
  }

  // POST /api/ai-ask {"question": "..."} -> the PC answers from the camera data within ~30 s
  @Post("ai-ask")
  @HttpCode(200)
  async ask(@Body() b: { question?: unknown; lang?: unknown }) {
    const question = String(b?.question ?? "").trim().slice(0, 500);
    if (question.length < 3) fail("Please type a question.", 400);
    const id = `q${Date.now()}`;
    await this.put(`requests/${id}.json`, { type: "ask", id, question, lang: b?.lang === "gu" ? "gu" : "en", at: new Date().toISOString() });
    return { ok: true, id };
  }
}
