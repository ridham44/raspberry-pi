import { Controller, Get, Query } from "@nestjs/common";
import { DEVICE, istDayStartUtc } from "../common/config";
import { SupabaseService, fail } from "../common/supabase.service";

/** Read-only live data (ported from web/app/api/{count,count/history,status,cabin,tables,objects,visits}). */
@Controller()
export class LiveController {
  constructor(private readonly sb: SupabaseService) {}

  // GET /api/count -> live counts (with today's manual corrections applied to "inside")
  @Get("count")
  async count() {
    const db = this.sb.anon;
    const [l, c] = await Promise.all([
      db.from("live_state").select("*").eq("device_id", DEVICE).maybeSingle(),
      db.from("corrections").select("delta").eq("device_id", DEVICE).gte("ts", istDayStartUtc()),
    ]);
    if (l.error) fail(l.error.message);
    if (!l.data) fail("no data from device yet", 404);
    const corr = (c.data ?? []).reduce((a: number, r: { delta: number }) => a + r.delta, 0);
    return { ...l.data, inside_raw: l.data.inside, correction: corr, inside: Math.max(0, l.data.inside + corr) };
  }

  // GET /api/count/history?range=day (default, last 30 days) | hour (today, or ?date=YYYY-MM-DD)
  @Get("count/history")
  async history(@Query("range") range = "day", @Query("date") date?: string) {
    const db = this.sb.anon;
    if (range === "hour") {
      const d = date ?? new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const { data, error } = await db.from("hourly_stats").select("hour,ins,outs").eq("device_id", DEVICE)
        .gte("hour", `${d}T00:00:00`).lt("hour", `${d}T23:59:59`).order("hour");
      if (error) fail(error.message);
      return { range, date: d, timezone: "Asia/Kolkata", data };
    }
    const { data, error } = await db.from("daily_stats").select("day,ins,outs,visits,avg_duration_s")
      .eq("device_id", DEVICE).order("day", { ascending: false }).limit(30);
    if (error) fail(error.message);
    return { range: "day", timezone: "Asia/Kolkata", data };
  }

  // GET /api/status -> device health (online = data in the last 45 seconds)
  @Get("status")
  async status() {
    const { data, error } = await this.sb.anon.from("devices")
      .select("id,name,last_seen,fps,cpu_temp,source,error,video_url").eq("id", DEVICE).maybeSingle();
    if (error) fail(error.message);
    if (!data) fail("device not found", 404);
    const online = !!data.last_seen && Date.now() - new Date(data.last_seen).getTime() < 45e3;
    return { ...data, online };
  }

  // GET /api/cabin -> people cards, objects now / unique today, in cabin, visitors, peak
  @Get("cabin")
  async cabin() {
    const { data, error } = await this.sb.anon.from("live_cabin").select("*").eq("device_id", DEVICE).maybeSingle();
    if (error) fail(error.message);
    if (!data) fail("no data from cabin monitor yet", 404);
    const age_s = Math.round((Date.now() - new Date(data.updated_at).getTime()) / 1000);
    return { ...data, age_s, live: age_s < 120 };
  }

  // GET /api/tables -> each table's live state (+ seats, meals) and today's table log
  @Get("tables")
  async tables() {
    const db = this.sb.anon;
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
  async objects(@Query("label") label?: string) {
    let q = this.sb.anon.from("object_events").select("label,track_key,in_time,out_time,duration_s,status")
      .eq("device_id", DEVICE).gte("in_time", istDayStartUtc()).order("in_time", { ascending: false }).limit(500);
    if (label) q = q.eq("label", label);
    const { data, error } = await q;
    if (error) fail(error.message);
    return data;
  }

  // GET /api/visits?status=inside|completed&limit=50
  @Get("visits")
  async visits(@Query("status") status?: string, @Query("limit") limitQ?: string) {
    const limit = Math.min(500, Number(limitQ ?? 50) || 50);
    let q = this.sb.anon.from("visits").select("*").eq("device_id", DEVICE).order("in_time", { ascending: false }).limit(limit);
    if (status === "inside" || status === "completed") q = q.eq("status", status);
    const { data, error } = await q;
    if (error) fail(error.message);
    const now = Date.now();
    return (data ?? []).map((v) => ({ ...v, duration_s: v.duration_s ?? Math.round((now - new Date(v.in_time).getTime()) / 1000) }));
  }
}
