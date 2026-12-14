import { randomBytes } from "node:crypto";
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { Roles, forgetUser } from "../auth/auth.guard";
import { env } from "../common/config";
import { MailService, type MailResult } from "../common/mail.service";
import { SupabaseService, fail } from "../common/supabase.service";
import { hashToken } from "../pc/pc.controller";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const USERNAME = /^[A-Za-z0-9._@-]{3,40}$/;
const COMPANY_ROLES = ["owner", "admin", "viewer"];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,60}\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9][0-9 -]{6,18}$/;

/** Database errors -> a message the super-admin can act on. */
function dbFail(e: { code?: string; message?: string } | null): never {
  const m = e?.message ?? "";
  if (e?.code === "23505") fail(m.includes("username") ? "That username is already taken." : "That short name is already used by another company.", 409);
  if (e?.code === "22023") fail("The password must be at least 8 characters.", 400);
  if (e?.code === "23514") fail("Some details are not valid (short name: small letters, numbers, dashes).", 400);
  fail("The database could not complete this. Please try again in a minute.", 500);
}

const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

/** Checked contact details from a request body (only the fields that were sent). */
function contact(b: Record<string, unknown>, required: boolean) {
  const out: { email?: string | null; phone?: string | null; location?: string | null } = {};
  if (required || b?.email !== undefined) {
    const e = str(b?.email, 120).toLowerCase();
    if (!EMAIL.test(e)) fail("Enter a valid e-mail address.", 400);
    out.email = e;
  }
  if (required || b?.phone !== undefined) {
    const p = str(b?.phone, 20);
    if (!PHONE.test(p)) fail("Enter a valid mobile number (digits, may start with +).", 400);
    out.phone = p;
  }
  if (required || b?.location !== undefined) {
    const l = str(b?.location, 120);
    if (!l) fail("Company location is required.", 400);
    out.location = l;
  }
  return out;
}

/** The website's sign-in page, for e-mails: APP_URL, else the address this request came in on. */
function loginUrl(req: Request) {
  if (env.appUrl) return `${env.appUrl}/login`;
  const h = (k: string) => { const v = req.headers[k]; return (Array.isArray(v) ? v[0] : v)?.split(",")[0].trim(); };
  return `${h("x-forwarded-proto") || req.protocol}://${h("x-forwarded-host") || h("host")}/login`;
}

/** Super-admin only: customer companies and their logins (the Companies page). */
@Roles("superadmin")
@Controller("admin")
export class AdminController {
  constructor(private readonly sb: SupabaseService, private readonly mail: MailService) {}

  /** E-mail a login's details; the result tells the page whether to show them on screen instead. */
  private async mailLogin(to: string | null | undefined, company: string, username: string, password: string, req: Request, reset = false): Promise<MailResult | null> {
    if (!to) return null;
    return this.mail.send(this.mail.loginMail({ to, company, username, password, loginUrl: loginUrl(req), reset }));
  }

  /** Fails with a clear message when schema 7 (contact details, first-login password) is not in the database yet. */
  private async needSchema7() {
    const { error } = await this.sb.admin.from("app_users").select("email, must_change_password").limit(1);
    if (error) fail("The database needs an update first: run supabase/schema7_contact_firstlogin.sql in Supabase.", 503);
  }

  // GET /api/admin/mail -> is e-mail (SMTP) set up?
  @Get("mail")
  mailStatus() {
    return { configured: this.mail.configured };
  }

  // GET /api/admin/companies -> every company with its logins, cameras (and how many sent data in the last
  // 10 minutes), PCs (and how many are online: seen in the last 3 minutes) and last data
  @Get("companies")
  async companies() {
    const db = this.sb.admin;
    const [co, us, dev, pcs] = await Promise.all([
      db.from("companies").select("*").order("created_at"),
      db.from("app_users").select("company_id"),
      db.from("devices").select("company_id, last_seen"),
      db.from("company_pcs").select("company_id, revoked_at, last_seen"),
    ]);
    if (co.error) dbFail(co.error);
    const now = Date.now(), within = (t: string | null | undefined, min: number) => !!t && now - new Date(t).getTime() < min * 60e3;
    const count = <T extends { company_id: string | null }>(rows: T[] | null, id: string, keep: (r: T) => boolean = () => true) =>
      (rows ?? []).filter((r) => r.company_id === id && keep(r)).length;
    return {
      companies: (co.data ?? []).map((c) => {
        const seen = (dev.data ?? []).filter((d) => d.company_id === c.id && d.last_seen).map((d) => d.last_seen as string).sort();
        const { id, slug, name, status, created_at, email = null, phone = null, location = null } = c;
        return { id, slug, name, status, created_at, email, phone, location, users: count(us.data, c.id), cameras: count(dev.data, c.id),
          cameras_live: count(dev.data, c.id, (d) => within(d.last_seen, 10)),
          pcs: count(pcs.data, c.id, (p) => !p.revoked_at),
          pcs_online: count(pcs.data, c.id, (p) => !p.revoked_at && within(p.last_seen, 3)),
          last_seen: seen.at(-1) ?? null };
      }),
    };
  }

  // POST /api/admin/companies {name, slug, email, phone, location, username, password} -> new company + its owner
  // login (who must change the password at first sign-in); the details are e-mailed to the company's e-mail.
  @Post("companies")
  @HttpCode(200)
  async create(@Body() b: Record<string, unknown>, @Req() req: Request) {
    const name = str(b?.name, 80), slug = str(b?.slug, 31).toLowerCase(), username = str(b?.username, 40), password = String(b?.password ?? "");
    if (!name) fail("Company name is required.", 400);
    if (!SLUG.test(slug)) fail("Short name: 2-31 small letters, numbers or dashes, e.g. zxc-traders.", 400);
    if (!USERNAME.test(username)) fail("Username: 3-40 letters, numbers or . _ @ -", 400);
    if (password.length < 8 || password.length > 200) fail("The password must be at least 8 characters.", 400);
    const info = contact(b, true);
    await this.needSchema7();
    const { data, error } = await this.sb.admin.rpc("create_company",
      { p_slug: slug, p_name: name, p_owner_username: username, p_owner_password: password });
    if (error) dbFail(error);
    const id = data as string;
    const [c, u] = await Promise.all([
      this.sb.admin.from("companies").update(info).eq("id", id),
      this.sb.admin.from("app_users").update({ email: info.email, must_change_password: true }).eq("company_id", id),
    ]);
    if (c.error || u.error) fail("The company was created, but its contact details could not be saved. Edit it to add them.", 500);
    return { ok: true, id, mail: await this.mailLogin(info.email, name, username, password, req) };
  }

  // PATCH /api/admin/companies/<id> {name?, email?, phone?, location?, status?: "active" | "suspended"}
  @Patch("companies/:id")
  async update(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const patch: Record<string, string | null | undefined> = { ...contact(b, false) };
    if (Object.keys(patch).length) await this.needSchema7();
    if (b?.name !== undefined) { const n = str(b.name, 80); if (!n) fail("Company name is required.", 400); patch.name = n; }
    if (b?.status !== undefined) {
      if (b.status !== "active" && b.status !== "suspended") fail("bad status", 400);
      patch.status = b.status as string;
    }
    if (!Object.keys(patch).length) fail("nothing to change", 400);
    const { data: cur } = await this.sb.admin.from("companies").select("slug").eq("id", id).maybeSingle();
    if (!cur) fail("not found", 404);
    if (cur.slug === "work24" && patch.status === "suspended") fail("Work24 (our own company) cannot be suspended.", 400);
    const { error } = await this.sb.admin.from("companies").update(patch).eq("id", id);
    if (error) dbFail(error);
    return { ok: true };
  }

  // DELETE /api/admin/companies/<id> {confirm: "<short name>"} -> deletes the company with its logins, PCs,
  // cameras and all their data. Needs the short name typed again; Work24 can never be deleted.
  @Delete("companies/:id")
  async remove(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { data: cur } = await this.sb.admin.from("companies").select("slug").eq("id", id).maybeSingle();
    if (!cur) fail("not found", 404);
    if (cur.slug === "work24") fail("Work24 (our own company) cannot be deleted.", 400);
    if (str(b?.confirm, 31) !== cur.slug) fail("Type the company's short name to confirm.", 400);
    const { error } = await this.sb.admin.from("companies").delete().eq("id", id);
    if (error) dbFail(error);
    return { ok: true };
  }

  // GET /api/admin/companies/<id>/pcs -> the company's office PCs (never their tokens)
  @Get("companies/:id/pcs")
  async pcs(@Param("id") id: string) {
    if (!UUID.test(id)) fail("bad id", 400);
    const [pcs, dev] = await Promise.all([
      this.sb.admin.from("company_pcs").select("id, name, created_at, last_seen, revoked_at").eq("company_id", id).order("created_at"),
      this.sb.admin.from("devices").select("pc_id").eq("company_id", id),
    ]);
    if (pcs.error) dbFail(pcs.error);
    return { pcs: (pcs.data ?? []).map((p) => ({ ...p, cameras: (dev.data ?? []).filter((d) => d.pc_id === p.id).length })) };
  }

  // POST /api/admin/companies/<id>/pcs {name} -> a new PC token. It is returned ONCE here and stored only as a hash:
  // put it into the office PC's setup (cloud.yaml: api_url + pc_token). Everything that PC sends belongs to this company.
  @Post("companies/:id/pcs")
  @HttpCode(200)
  async addPc(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const name = str(b?.name, 60) || "Office PC";
    const { data: co } = await this.sb.admin.from("companies").select("id").eq("id", id).maybeSingle();
    if (!co) fail("not found", 404);
    const token = `npc_${randomBytes(24).toString("hex")}`;
    const { error } = await this.sb.admin.from("company_pcs").insert({ company_id: id, name, token_hash: hashToken(token) });
    if (error) dbFail(error);
    return { ok: true, token };
  }

  // DELETE /api/admin/pcs/<id> -> revokes the PC token: that PC can no longer send data (its data stays)
  @Delete("pcs/:id")
  async revokePc(@Param("id") id: string) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { error } = await this.sb.admin.from("company_pcs").update({ revoked_at: new Date().toISOString() }).eq("id", id).is("revoked_at", null);
    if (error) dbFail(error);
    return { ok: true };
  }

  // GET /api/admin/companies/<id>/users -> the company's logins (never passwords)
  @Get("companies/:id/users")
  async users(@Param("id") id: string) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { data, error } = await this.sb.admin.from("app_users")
      .select("*").eq("company_id", id).order("created_at");
    if (error) dbFail(error);
    return { users: (data ?? []).map((u) => ({ id: u.id, username: u.username, role: u.role, disabled: u.disabled, last_login: u.last_login,
      created_at: u.created_at, email: u.email ?? null, must_change_password: !!u.must_change_password })) };
  }

  // POST /api/admin/companies/<id>/users {username, password, role, email?} -> adds a login to the company (must change
  // the password at first sign-in); with an e-mail the details are sent there.
  @Post("companies/:id/users")
  @HttpCode(200)
  async addUser(@Param("id") id: string, @Body() b: Record<string, unknown>, @Req() req: Request) {
    if (!UUID.test(id)) fail("bad id", 400);
    const username = str(b?.username, 40), password = String(b?.password ?? ""), role = str(b?.role, 10);
    if (!USERNAME.test(username)) fail("Username: 3-40 letters, numbers or . _ @ -", 400);
    if (!COMPANY_ROLES.includes(role)) fail("Role must be owner, admin or viewer.", 400);
    if (password.length < 8 || password.length > 200) fail("The password must be at least 8 characters.", 400);
    const email = str(b?.email) ? contact({ email: b.email }, false).email : null;
    await this.needSchema7();
    const { data: co } = await this.sb.admin.from("companies").select("name").eq("id", id).maybeSingle();
    if (!co) fail("not found", 404);
    const { data, error } = await this.sb.admin.rpc("create_user", { p_company: id, p_username: username, p_password: password, p_role: role });
    if (error) dbFail(error);
    await this.sb.admin.from("app_users").update({ email, must_change_password: true }).eq("id", data as string);
    return { ok: true, id: data as string, mail: await this.mailLogin(email, co.name, username, password, req) };
  }

  // PATCH /api/admin/users/<id> {password?, disabled?, role?, email?} -> reset a password (the login must change it
  // at next sign-in; e-mailed when the login has an e-mail), switch a login off/on, change role or e-mail
  @Patch("users/:id")
  async updateUser(@Param("id") id: string, @Body() b: Record<string, unknown>, @Req() req: Request) {
    if (!UUID.test(id)) fail("bad id", 400);
    await this.needSchema7();
    const { data: u } = await this.sb.admin.from("app_users").select("role, username, email, company:companies(name)").eq("id", id).maybeSingle();
    if (!u) fail("not found", 404);
    if (u.role === "superadmin") fail("Super-admin logins are not changed here.", 400);
    if (b?.password !== undefined) {
      const p = String(b.password);
      if (p.length < 8 || p.length > 200) fail("The password must be at least 8 characters.", 400);
      const { error } = await this.sb.admin.rpc("set_password", { p_user: id, p_password: p });
      if (error) dbFail(error);
    }
    const patch: Record<string, unknown> = {};
    if (b?.password !== undefined) patch.must_change_password = true;
    if (b?.email !== undefined) patch.email = str(b.email) ? contact({ email: b.email }, false).email : null;
    if (typeof b?.disabled === "boolean") patch.disabled = b.disabled;
    if (b?.role !== undefined) { if (!COMPANY_ROLES.includes(String(b.role))) fail("Role must be owner, admin or viewer.", 400); patch.role = b.role; }
    if (Object.keys(patch).length) {
      const { error } = await this.sb.admin.from("app_users").update(patch).eq("id", id);
      if (error) dbFail(error);
    }
    forgetUser(id);
    if (b?.password === undefined) return { ok: true };
    const company = (u as { company?: { name?: string } | null }).company?.name ?? "NetraIQ";
    const to = (patch.email as string | null | undefined) ?? u.email;
    return { ok: true, mail: await this.mailLogin(to, company, u.username, String(b.password), req, true) };
  }

  // DELETE /api/admin/users/<id> -> removes a company login (the company and its data stay)
  @Delete("users/:id")
  async removeUser(@Param("id") id: string) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { data: u } = await this.sb.admin.from("app_users").select("role").eq("id", id).maybeSingle();
    if (!u) fail("not found", 404);
    if (u.role === "superadmin") fail("Super-admin logins are not changed here.", 400);
    const { error } = await this.sb.admin.from("app_users").delete().eq("id", id);
    if (error) dbFail(error);
    forgetUser(id);
    return { ok: true };
  }
}
