import { Controller, Get, Query } from "@nestjs/common";
import { Me } from "../auth/auth.guard";
import type { Session } from "../auth/session";
import { istDayStartUtc } from "../common/config";
import { CompanyService } from "../company/company.service";
import { SupabaseService, fail } from "../common/supabase.service";

/** Read-only live data of the logged-in user's company. Every route takes an optional ?camera=<id or chNN> (one of
 *  the company's cameras); without it the company's default camera is used. */
@Controller()
export class LiveController {
  constructor(private readonly sb: SupabaseService, private readonly co: CompanyService) {}

  // GET /api/count -> live counts (with today's manual corrections applied to "inside")
  @Get("count")
  async count(@Me() s: Session, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    const db = this.sb.admin;
    const [l, c] = await Promise.all([
      db.from("live_state").select("*").eq("device_id", DEVICE).maybeSingle(),
      db.from("corrections").select("delta").eq("device_id", DEVICE).gte("ts", istDayStartUtc()),
    ]);
    if (l.error) fail(l.error.message);
    if (!l.data) fail("no data from device yet", 404);
    const corr = (c.data ?? []).reduce((a: number, r: { delta: number }) => a + r.delta, 0);
    return { ...l.data, inside_raw: l.data.inside, correction: corr, inside: Math.max(0, l.data.inside + corr) };
  }

  // GET /api/status -> device health (online = data in the last 45 seconds)
  @Get("status")
  async status(@Me() s: Session, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    const { data, error } = await this.sb.admin.from("devices")
      .select("id,name,last_seen,fps,source,error,video_url").eq("id", DEVICE).maybeSingle();
    if (error) fail(error.message);
    if (!data) fail("device not found", 404);
    const online = !!data.last_seen && Date.now() - new Date(data.last_seen).getTime() < 45e3;
    return { ...data, online };
  }

  // GET /api/cabin -> people cards, objects now / unique today, in cabin, visitors, peak
  @Get("cabin")
  async cabin(@Me() s: Session, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    const { data, error } = await this.sb.admin.from("live_cabin").select("*").eq("device_id", DEVICE).maybeSingle();
    if (error) fail(error.message);
    if (!data) fail("no data from cabin monitor yet", 404);
    const age_s = Math.round((Date.now() - new Date(data.updated_at).getTime()) / 1000);
    return { ...data, age_s, live: age_s < 120 };
  }

  // GET /api/tables -> each table's live state (+ seats, meals) and today's table log
  @Get("tables")
  async tables(@Me() s: Session, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    const db = this.sb.admin;
    const [t, e, d] = await Promise.all([
      db.from("live_tables").select("table_id,data,updated_at").eq("device_id", DEVICE).order("table_id"),
      db.from("table_events").select("table_id,ts,kind,from_state,to_state,prev_duration_s,notes,food_items,person_count")
        .eq("device_id", DEVICE).gte("ts", istDayStartUtc()).order("ts", { ascending: false }).limit(300),
      db.from("devices").select("last_seen").eq("id", DEVICE).maybeSingle(),
    ]);
    if (t.error) fail(t.error.message);
    const last = Math.max(d.data?.last_seen ? new Date(d.data.last_seen).getTime() : 0,
      ...(t.data ?? []).map((r) => new Date(r.updated_at).getTime()));
    const online = last > 0 && Date.now() - last < 45e3;
    return {
      online, last_seen: last ? new Date(last).toISOString() : null,
      tables: (t.data ?? []).map((r) => ({ ...r.data, updated_at: r.updated_at, state: online ? r.data.state : "SCENE_UNCERTAIN",
        camera_offline: !online })),
      events: e.data ?? [],
    };
  }

  // GET /api/objects?label=chair -> today's object in/out log (newest first)
  @Get("objects")
  async objects(@Me() s: Session, @Query("label") label?: string, @Query("camera") camera?: string) {
    const DEVICE = await this.co.camera(s, camera);
    let q = this.sb.admin.from("object_events").select("label,track_key,in_time,out_time,duration_s,status")
      .eq("device_id", DEVICE).gte("in_time", istDayStartUtc()).order("in_time", { ascending: false }).limit(500);
    if (label) q = q.eq("label", label);
    const { data, error } = await q;
    if (error) fail(error.message);
    return data;
  }

  // GET /api/visits?status=inside|completed&limit=50&camera=<id|chNN|all>
  @Get("visits")
  async visits(@Me() s: Session, @Query("status") status?: string, @Query("limit") limitQ?: string, @Query("camera") camera?: string,
    @Query("from") from?: string, @Query("to") to?: string) {
    const limit = Math.min(500, Number(limitQ ?? 50) || 50);
    // ?camera=all -> every camera of the company (Visits page), else one camera
    const ids = camera === "all" ? (await this.co.overview(s)).cameras.map((c) => c.id) : [await this.co.camera(s, camera)];
    if (!ids.length) return [];
    let q = this.sb.admin.from("visits").select("*").in("device_id", ids).order("in_time", { ascending: false }).limit(limit);
    if (status === "inside" || status === "completed") q = q.eq("status", status);
    const iso = (v?: string) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
    if (iso(from)) q = q.gte("in_time", iso(from)!);                 // ?from=&to= (ISO times): one day for the Visits page
    if (iso(to)) q = q.lt("in_time", iso(to)!);
    const { data, error } = await q;
    if (error) fail(error.message);
    const now = Date.now();
    return (data ?? []).map((v) => ({ ...v, duration_s: v.duration_s ?? Math.round((now - new Date(v.in_time).getTime()) / 1000) }));
  }
}
