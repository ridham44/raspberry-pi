import { Controller, Get } from "@nestjs/common";
import { Me } from "../auth/auth.guard";
import type { Session } from "../auth/session";
import { MAX_AI } from "../common/config";
import { CompanyService } from "../company/company.service";
import { SupabaseService, fail } from "../common/supabase.service";

/** The logged-in company's own cameras and live summaries (replaces the website's direct database reads). */
@Controller()
export class CamerasController {
  constructor(private readonly sb: SupabaseService, private readonly co: CompanyService) {}

  // GET /api/cameras -> {gateway: {video_url, last_seen, source} | null, max_ai, cameras: [{key, id, name, last_seen,
  //                      live: {in_cabin, objects_now, updated_at} | null}]}
  @Get("cameras")
  async cameras(@Me() s: Session) {
    const { cameras, gateway } = await this.co.overview(s);
    const ids = cameras.map((c) => c.id);
    const live = ids.length ? await this.sb.admin.from("live_cabin").select("device_id, in_cabin, objects_now, updated_at").in("device_id", ids) : { data: [], error: null };
    if (live.error) fail(live.error.message);
    return { gateway, max_ai: MAX_AI,
      cameras: cameras.map((c) => ({ ...c, live: (live.data ?? []).find((l) => l.device_id === c.id) ?? null })) };
  }

  // GET /api/cabin/all -> every camera's people cards, objects and counts (Live analysis)
  @Get("cabin/all")
  async cabinAll(@Me() s: Session) {
    const { cameras } = await this.co.overview(s);
    if (!cameras.length) return { rows: [] };
    const { data, error } = await this.sb.admin.from("live_cabin")
      .select("device_id, in_cabin, objects_now, people, updated_at").in("device_id", cameras.map((c) => c.id));
    if (error) fail(error.message);
    return { rows: data ?? [] };
  }
}
