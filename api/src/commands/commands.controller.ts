import { Body, Controller, HttpCode, Post, Query } from "@nestjs/common";
import { Me, Roles } from "../auth/auth.guard";
import type { Session } from "../auth/session";
import { MAX_AI, env } from "../common/config";
import { CompanyService } from "../company/company.service";
import { SupabaseService, fail } from "../common/supabase.service";

/** Commands for the company's office PC. Only owners and admins may send them (viewers only look). */
@Roles("owner", "admin")
@Controller()
export class CommandsController {
  constructor(private readonly sb: SupabaseService, private readonly co: CompanyService) {}

  // POST /api/ai-cameras {"cams": ["ch05", "ch12"]} -> the office gateway runs AI on exactly these cameras (max MAX_AI)
  @Post("ai-cameras")
  @HttpCode(200)
  async aiCameras(@Me() s: Session, @Body() b: { cams?: unknown }) {
    const GATEWAY_DEVICE = await this.co.gateway(s);
    const valid = new Set((await this.co.overview(s)).cameras.map((c) => c.key));
    const cams: string[] = Array.isArray(b?.cams) ? [...new Set<string>(b.cams.map(String))].filter((k) => valid.has(k)) : [];
    if (cams.length > MAX_AI) fail(`at most ${MAX_AI} cameras can be processed at once`, 400);
    const db = this.sb.admin;
    // a newer choice replaces any older one the PC has not picked up yet
    await db.from("commands").update({ status: "failed", result: { error: "replaced by a newer selection" }, finished_at: new Date().toISOString() })
      .eq("device_id", GATEWAY_DEVICE).eq("kind", "ai_select").eq("status", "pending");
    const { data, error } = await db.from("commands").insert({ device_id: GATEWAY_DEVICE, kind: "ai_select", params: { cams } })
      .select("id").single();
    if (error) fail(error.message);
    return { ok: true, id: data.id, cams };
  }

  // POST /api/record {"seconds": 120} -> asks the camera to record a test video (one at a time)
  @Post("record")
  @HttpCode(200)
  async record(@Me() s: Session, @Body() b: { seconds?: unknown }, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    const seconds = Math.min(600, Math.max(10, Number(b?.seconds) || 120));
    const db = this.sb.admin;
    const busy = await db.from("commands").select("id").eq("device_id", DEVICE).in("status", ["pending", "running"]).limit(1);
    if (busy.data?.length) fail("a recording is already running", 409);
    const { data, error } = await db.from("commands").insert({ device_id: DEVICE, kind: "record", params: { seconds, fps: 8 } })
      .select().single();
    if (error) fail(error.message);
    return { ok: true, command: data };
  }

  // POST /api/correction {"delta": 1 | -1, "pin": "...", "reason": "..."}
  @Post("correction")
  @HttpCode(200)
  async correction(@Me() s: Session, @Body() body: { delta?: unknown; pin?: unknown; reason?: unknown }, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    if (!body || (body.delta !== 1 && body.delta !== -1)) fail("delta must be 1 or -1", 400);
    if (!env.adminPin || body.pin !== env.adminPin) fail("wrong PIN", 401);
    const { data, error } = await this.sb.admin.from("corrections")
      .insert({ device_id: DEVICE, delta: body.delta, reason: String(body.reason ?? "").slice(0, 200) })
      .select().single();
    if (error) fail(error.message);
    return { ok: true, correction: data };
  }
}
