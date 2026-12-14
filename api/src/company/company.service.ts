import { Injectable } from "@nestjs/common";
import { DEVICE, GATEWAY_DEVICE } from "../common/config";
import { SupabaseService, fail } from "../common/supabase.service";
import type { Session } from "../auth/session";

export type Cam = { key: string; id: string; name: string; last_seen: string | null; fps: number | null; source: string | null; error: string | null };
export type Gateway = { id: string; video_url: string | null; last_seen: string | null; source: string | null };

/** A camera id ends in chNN (nvr-ch08, acme-ch01). The office PC's gateway is the "-nvr" / "-gateway" device. */
const CAM_KEY = /ch\d+$/;
const isGateway = (id: string) => id === GATEWAY_DEVICE || /-(gateway|nvr)$/.test(id);

/** Which cameras, gateway and files belong to the logged-in user's company. Every data route goes through here,
 *  so a company can only ever reach its own cameras and files. */
@Injectable()
export class CompanyService {
  private ids = new Map<string, string>();                              // slug -> company id (built-in Work24 login)

  constructor(private readonly sb: SupabaseService) {}

  async companyId(s: Session): Promise<string> {
    if (s.companyId) return s.companyId;
    if (!s.companySlug) fail("No company.", 403);
    const hit = this.ids.get(s.companySlug);
    if (hit) return hit;
    const { data } = await this.sb.admin.from("companies").select("id").eq("slug", s.companySlug).maybeSingle();
    if (!data) fail("Company not found.", 403);
    this.ids.set(s.companySlug, data.id);
    return data.id;
  }

  /** The company's cameras (oldest key first) and its gateway. */
  async overview(s: Session): Promise<{ cameras: Cam[]; gateway: Gateway | null }> {
    const { data, error } = await this.sb.admin.from("devices")
      .select("id, name, last_seen, fps, source, error, video_url").eq("company_id", await this.companyId(s)).order("id");
    if (error) fail(error.message);
    const rows = data ?? [];
    const cameras = rows.filter((d) => CAM_KEY.test(d.id)).map((d) => ({
      key: /(ch\d+)$/.exec(d.id)![1], id: d.id, name: d.name, last_seen: d.last_seen, fps: d.fps, source: d.source, error: d.error }));
    cameras.sort((a, b) => Number(a.key.slice(2)) - Number(b.key.slice(2)));
    const g = rows.find((d) => isGateway(d.id));
    return { cameras, gateway: g ? { id: g.id, video_url: g.video_url, last_seen: g.last_seen, source: g.source } : null };
  }

  /** The camera a request is about: ?camera=<id or chNN> if it is the company's, else its default camera
   *  (Work24: Development, nvr-ch08; others: their first camera). */
  async camera(s: Session, requested?: string): Promise<string> {
    const { cameras } = await this.overview(s);
    if (requested) {
      const c = cameras.find((x) => x.id === requested || x.key === requested);
      if (!c) fail("Camera not found.", 404);
      return c.id;
    }
    const pick = cameras.find((c) => c.id === DEVICE) ?? cameras[0];
    if (!pick) fail("No cameras connected yet.", 404);
    return pick.id;
  }

  /** The gateway device that receives this company's commands (AI on/off). */
  async gateway(s: Session): Promise<string> {
    const { gateway } = await this.overview(s);
    if (!gateway) fail("Your office PC has not connected yet.", 404);
    return gateway.id;
  }

  /** Where this company's files live in the shared storage: Work24 keeps its original paths, others get c/<slug>/. */
  prefix(s: Session): string {
    return !s.companySlug || s.companySlug === "work24" ? "" : `c/${s.companySlug}/`;
  }
}
