import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { randomBytes } from "node:crypto";
import { SupabaseService, fail } from "../common/supabase.service";

const BUCKET = "ai-reports";
const INDEX = "alerts/index.json";
const ALERT_ID = /^\d{8}-\d{6}-[a-z_]+-[0-9a-f]{4}$/;

type Staff = { id: string; name: string; role?: string; photos: string[]; added: string; consent: boolean };

/** Notifications (written by the site's edge app) and enrolled staff (used by the camera AI's face check). */
@Controller()
export class AlertsController {
  constructor(private readonly sb: SupabaseService) {}

  private async readJson<T>(path: string, fallback: T): Promise<T> {
    const { data, error } = await this.sb.admin.storage.from(BUCKET).download(path);
    if (error || !data) return fallback;
    try { return JSON.parse(await data.text()) as T; } catch { return fallback; }
  }

  private async sendImage(path: string, res: Response) {
    const { data, error } = await this.sb.admin.storage.from(BUCKET).download(path);
    if (error || !data) { res.status(404).json({ error: "not found" }); return; }
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(Buffer.from(await data.arrayBuffer()));
  }

  // GET /api/notifications -> {notifications: [...newest first]}  (?kind=fall|unknown_person|smoking|fire, ?day=YYYY-MM-DD)
  @Get("notifications")
  async list(@Query("kind") kind?: string, @Query("day") day?: string) {
    let all = await this.readJson<{ id: string; kind: string; at: string }[]>(INDEX, []);
    if (kind) all = all.filter((a) => a.kind === kind);
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) all = all.filter((a) => a.id.startsWith(day.replace(/-/g, "")));
    return { notifications: all };
  }

  // GET /api/notifications/image?path=alerts/<day>/<id>.jpg -> the notification's picture
  @Get("notifications/image")
  async image(@Query("path") p: string, @Res() res: Response) {
    if (!/^alerts\/\d{4}-\d{2}-\d{2}\/\d{8}-\d{6}-[a-z_]+-[0-9a-f]{4}\.jpg$/.test(p ?? "")) fail("bad path", 400);
    await this.sendImage(p, res);
  }

  // DELETE /api/notifications/<id> -> clears one notification: its record and its snapshot
  @Delete("notifications/:id")
  async clearOne(@Param("id") id: string) {
    if (!ALERT_ID.test(id ?? "")) fail("bad id", 400);
    const all = await this.readJson<{ id: string }[]>(INDEX, []);
    await this.removeFiles([id]);
    await this.writeIndex(all.filter((a) => a.id !== id));
    return { ok: true };
  }

  // DELETE /api/notifications (?kind=..., ?day=YYYY-MM-DD) -> clears all notifications (or those of one kind / day),
  // records and snapshots
  @Delete("notifications")
  async clearAll(@Query("kind") kind?: string, @Query("day") day?: string) {
    const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.replace(/-/g, "") : "";
    const all = await this.readJson<{ id: string; kind: string }[]>(INDEX, []);
    const hit = (a: { id: string; kind: string }) => (!kind || a.kind === kind) && (!d || a.id.startsWith(d));
    const gone = all.filter(hit);
    await this.removeFiles(gone.map((a) => a.id).filter((id) => ALERT_ID.test(id)));
    if (!kind && !d) {                                     // also anything older than the list (it keeps the newest 500)
      const { data: days } = await this.sb.admin.storage.from(BUCKET).list("alerts", { limit: 1000 });
      for (const d of (days ?? []).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.name))) {
        const { data: files } = await this.sb.admin.storage.from(BUCKET).list(`alerts/${d.name}`, { limit: 1000 });
        const paths = (files ?? []).map((f) => `alerts/${d.name}/${f.name}`);
        for (let i = 0; i < paths.length; i += 100) await this.sb.admin.storage.from(BUCKET).remove(paths.slice(i, i + 100));
      }
    }
    await this.writeIndex(all.filter((a) => !hit(a)));
    return { ok: true, cleared: gone.length };
  }

  private async removeFiles(ids: string[]) {
    const paths = ids.flatMap((id) => {
      const day = `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}`;
      return [`alerts/${day}/${id}.json`, `alerts/${day}/${id}.jpg`];
    });
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await this.sb.admin.storage.from(BUCKET).remove(paths.slice(i, i + 100));
      if (error) fail(error.message);
    }
  }

  private async writeIndex(list: unknown[]) {
    const { error } = await this.sb.admin.storage.from(BUCKET)
      .upload(INDEX, JSON.stringify(list), { contentType: "application/json", upsert: true, cacheControl: "0" });
    if (error) fail(error.message);
  }

  // ------------------------------------------------------------------ staff (face enrollment)
  // GET /api/staff -> {staff: [{id, name, role, photos, added}]}
  @Get("staff")
  async staff() {
    return { staff: await this.readJson<Staff[]>("staff/index.json", []) };
  }

  // GET /api/staff/photo?f=<file> -> one enrolled face photo
  @Get("staff/photo")
  async photo(@Query("f") f: string, @Res() res: Response) {
    if (!/^[0-9a-f]{12}-\d\.jpg$/.test(f ?? "")) fail("bad file", 400);
    await this.sendImage(`staff/photos/${f}`, res);
  }

  // POST /api/staff {name, role?, consent: true, photos: ["data:image/jpeg;base64,...", ...]} -> enrolls a person
  @Post("staff")
  @HttpCode(200)
  async add(@Body() b: { name?: unknown; role?: unknown; consent?: unknown; photos?: unknown }) {
    const name = String(b?.name ?? "").trim().slice(0, 80);
    const role = String(b?.role ?? "").trim().slice(0, 80);
    if (!name) fail("Name is required", 400);
    if (b?.consent !== true) fail("The person's consent is required before enrolling their face", 400);
    const photos = Array.isArray(b?.photos) ? b.photos.filter((p): p is string => typeof p === "string") : [];
    if (photos.length < 1 || photos.length > 5) fail("Add 1 to 5 face photos", 400);
    const id = randomBytes(6).toString("hex");
    const files: string[] = [];
    for (const [i, p] of photos.entries()) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(p);
      if (!m) fail("Photos must be JPEG", 400);
      const buf = Buffer.from(m[1], "base64");
      if (buf.length > 1_500_000 || buf[0] !== 0xff || buf[1] !== 0xd8) fail("A photo is too big or not a JPEG", 400);
      const f = `${id}-${i}.jpg`;
      const { error } = await this.sb.admin.storage.from(BUCKET).upload(`staff/photos/${f}`, buf, { contentType: "image/jpeg", upsert: true });
      if (error) fail(error.message);
      files.push(f);
    }
    const list = await this.readJson<Staff[]>("staff/index.json", []);
    const entry: Staff = { id, name, role: role || undefined, photos: files, added: new Date().toISOString(), consent: true };
    await this.writeStaff([...list, entry]);
    return { ok: true, staff: entry };
  }

  // DELETE /api/staff/<id> -> removes the person and their photos
  @Delete("staff/:id")
  async remove(@Param("id") id: string) {
    if (!/^[0-9a-f]{12}$/.test(id)) fail("bad id", 400);
    const list = await this.readJson<Staff[]>("staff/index.json", []);
    const s = list.find((x) => x.id === id);
    if (!s) fail("not found", 404);
    await this.sb.admin.storage.from(BUCKET).remove(s.photos.map((f) => `staff/photos/${f}`));
    await this.writeStaff(list.filter((x) => x.id !== id));
    return { ok: true };
  }

  private async writeStaff(list: Staff[]) {
    const { error } = await this.sb.admin.storage.from(BUCKET)
      .upload("staff/index.json", JSON.stringify(list), { contentType: "application/json", upsert: true, cacheControl: "0" });
    if (error) fail(error.message);
  }
}
