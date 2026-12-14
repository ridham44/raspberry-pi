import { Body, Controller, HttpCode, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { createHash } from "node:crypto";
import { Public } from "../auth/auth.guard";
import { SupabaseService, fail } from "../common/supabase.service";

const DEVICE = /^[a-z0-9][a-z0-9_-]{2,40}$/;
/** The only database functions an office PC may call. Each is scoped to one of the PC's own cameras. */
const ALLOWED = new Set(["ingest", "claim_command", "finish_command", "refresh_online"]);

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/** Office PC -> database, through the website's API instead of with a database key on the PC.
 *  The PC sends its PC token (created in the Admin portal, shown once, stored only as a hash). The token decides
 *  which company the data belongs to; the PC can only touch cameras of that company. */
@Public()
@Controller("pc")
export class PcController {
  private seen = new Map<string, number>();                     // pc id -> last_seen written (not on every message)

  constructor(private readonly sb: SupabaseService) {}

  /** The company and PC behind a token, or a 401. Revoked PCs and suspended companies are refused. */
  private async login(req: Request) {
    const auth = String(req.headers.authorization ?? "");
    const token = /^Bearer (npc_[0-9a-f]{48})$/.exec(auth)?.[1];
    if (!token) fail("PC token required.", 401);
    const { data } = await this.sb.admin.from("company_pcs")
      .select("id, name, company_id, revoked_at, company:companies(slug, name, status)").eq("token_hash", hashToken(token)).maybeSingle();
    const company = (data as { company?: { slug: string; name: string; status: string } | null } | null)?.company;
    if (!data || data.revoked_at || company?.status !== "active") {
      await new Promise((r) => setTimeout(r, 600));              // slow down guessing
      fail("This PC token is not valid (revoked, or the company is suspended).", 401);
    }
    const now = Date.now();
    if (now - (this.seen.get(data.id) ?? 0) > 20_000) {          // "online" = seen in the last 3 minutes
      this.seen.set(data.id, now);
      // awaited: on Vercel the function may stop right after the response, which would drop a background update
      await this.sb.admin.from("company_pcs").update({ last_seen: new Date(now).toISOString() }).eq("id", data.id);
    }
    return { pcId: data.id as string, pcName: data.name as string, companyId: data.company_id as string, company: company! };
  }

  // POST /api/pc/hello -> {company: {slug, name}, pc, cameras: [...]}: lets the PC's setup check its login
  @Post("hello")
  @HttpCode(200)
  async hello(@Req() req: Request) {
    const pc = await this.login(req);
    const { data } = await this.sb.admin.from("devices").select("id, name, last_seen").eq("company_id", pc.companyId).order("id");
    return { company: { slug: pc.company.slug, name: pc.company.name }, pc: pc.pcName, cameras: data ?? [] };
  }

  // POST /api/pc/rpc/<name> {device, name?, args} -> the same database function the PC used to call directly
  // (ingest, claim_command, finish_command, refresh_online), for one of this company's cameras. A camera the
  // company does not have yet is created for it on first contact; another company's camera is refused.
  @Post("rpc/:fn")
  @HttpCode(200)
  async rpc(@Param("fn") fn: string, @Body() b: { device?: unknown; name?: unknown; args?: Record<string, unknown> }, @Req() req: Request) {
    const pc = await this.login(req);
    if (!ALLOWED.has(fn)) fail("Unknown function.", 404);
    const device = String(b?.device ?? "");
    if (!DEVICE.test(device)) fail("Camera id: 3-41 small letters, numbers, - or _.", 400);
    const db = this.sb.admin;
    let { data: dev } = await db.from("devices").select("id, company_id, device_key").eq("id", device).maybeSingle();
    if (!dev) {
      const name = String(b?.name ?? device).trim().slice(0, 80) || device;
      const ins = await db.from("devices").insert({ id: device, name, company_id: pc.companyId, pc_id: pc.pcId })
        .select("id, company_id, device_key").single();
      if (ins.error) fail("The camera could not be registered.", 500);
      dev = ins.data;
    }
    if (dev!.company_id !== pc.companyId) fail("This camera belongs to another company.", 403);
    const args = (b?.args && typeof b.args === "object" ? b.args : {}) as Record<string, unknown>;
    delete args.p_device; delete args.p_key;                      // the server sets these, never the PC
    const { data, error } = await db.rpc(fn, fn === "refresh_online" ? {} : { p_device: device, p_key: dev!.device_key, ...args });
    if (error) fail(error.message, error.code === "28000" ? 403 : 400);
    return data ?? null;
  }
}
