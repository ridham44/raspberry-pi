import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from "@nestjs/common";
import { Roles } from "../auth/auth.guard";
import { SupabaseService, fail } from "../common/supabase.service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const USERNAME = /^[A-Za-z0-9._@-]{3,40}$/;
const COMPANY_ROLES = ["owner", "admin", "viewer"];

/** Database errors -> a message the super-admin can act on. */
function dbFail(e: { code?: string; message?: string } | null): never {
  const m = e?.message ?? "";
  if (e?.code === "23505") fail(m.includes("username") ? "That username is already taken." : "That short name is already used by another company.", 409);
  if (e?.code === "22023") fail("The password must be at least 8 characters.", 400);
  if (e?.code === "23514") fail("Some details are not valid (short name: small letters, numbers, dashes).", 400);
  fail("The database could not complete this. Please try again in a minute.", 500);
}

const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

/** Super-admin only: customer companies and their logins (the Companies page). */
@Roles("superadmin")
@Controller("admin")
export class AdminController {
  constructor(private readonly sb: SupabaseService) {}

  // GET /api/admin/companies -> every company with its logins, cameras (and how many sent data in the last
  // 10 minutes), PCs (and how many are online: seen in the last 3 minutes) and last data
  @Get("companies")
  async companies() {
    const db = this.sb.admin;
    const [co, us, dev, pcs] = await Promise.all([
      db.from("companies").select("id, slug, name, status, created_at").order("created_at"),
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
        return { ...c, users: count(us.data, c.id), cameras: count(dev.data, c.id),
          cameras_live: count(dev.data, c.id, (d) => within(d.last_seen, 10)),
          pcs: count(pcs.data, c.id, (p) => !p.revoked_at),
          pcs_online: count(pcs.data, c.id, (p) => !p.revoked_at && within(p.last_seen, 3)),
          last_seen: seen.at(-1) ?? null };
      }),
    };
  }

  // POST /api/admin/companies {name, slug, username, password} -> new company + its owner login
  @Post("companies")
  @HttpCode(200)
  async create(@Body() b: Record<string, unknown>) {
    const name = str(b?.name, 80), slug = str(b?.slug, 31).toLowerCase(), username = str(b?.username, 40), password = String(b?.password ?? "");
    if (!name) fail("Company name is required.", 400);
    if (!SLUG.test(slug)) fail("Short name: 2-31 small letters, numbers or dashes, e.g. zxc-traders.", 400);
    if (!USERNAME.test(username)) fail("Username: 3-40 letters, numbers or . _ @ -", 400);
    if (password.length < 8 || password.length > 200) fail("The password must be at least 8 characters.", 400);
    const { data, error } = await this.sb.admin.rpc("create_company",
      { p_slug: slug, p_name: name, p_owner_username: username, p_owner_password: password });
    if (error) dbFail(error);
    return { ok: true, id: data as string };
  }

  // PATCH /api/admin/companies/<id> {name?, status?: "active" | "suspended"}
  @Patch("companies/:id")
  async update(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const patch: Record<string, string> = {};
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

  // GET /api/admin/companies/<id>/users -> the company's logins (never passwords)
  @Get("companies/:id/users")
  async users(@Param("id") id: string) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { data, error } = await this.sb.admin.from("app_users")
      .select("id, username, role, disabled, last_login, created_at").eq("company_id", id).order("created_at");
    if (error) dbFail(error);
    return { users: data ?? [] };
  }

  // POST /api/admin/companies/<id>/users {username, password, role} -> adds a login to the company
  @Post("companies/:id/users")
  @HttpCode(200)
  async addUser(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const username = str(b?.username, 40), password = String(b?.password ?? ""), role = str(b?.role, 10);
    if (!USERNAME.test(username)) fail("Username: 3-40 letters, numbers or . _ @ -", 400);
    if (!COMPANY_ROLES.includes(role)) fail("Role must be owner, admin or viewer.", 400);
    if (password.length < 8 || password.length > 200) fail("The password must be at least 8 characters.", 400);
    const { data, error } = await this.sb.admin.rpc("create_user", { p_company: id, p_username: username, p_password: password, p_role: role });
    if (error) dbFail(error);
    return { ok: true, id: data as string };
  }

  // PATCH /api/admin/users/<id> {password?, disabled?, role?} -> reset a password, switch a login off/on, change role
  @Patch("users/:id")
  async updateUser(@Param("id") id: string, @Body() b: Record<string, unknown>) {
    if (!UUID.test(id)) fail("bad id", 400);
    const { data: u } = await this.sb.admin.from("app_users").select("role").eq("id", id).maybeSingle();
    if (!u) fail("not found", 404);
    if (u.role === "superadmin") fail("Super-admin logins are not changed here.", 400);
    if (b?.password !== undefined) {
      const p = String(b.password);
      if (p.length < 8 || p.length > 200) fail("The password must be at least 8 characters.", 400);
      const { error } = await this.sb.admin.rpc("set_password", { p_user: id, p_password: p });
      if (error) dbFail(error);
    }
    const patch: Record<string, unknown> = {};
    if (typeof b?.disabled === "boolean") patch.disabled = b.disabled;
    if (b?.role !== undefined) { if (!COMPANY_ROLES.includes(String(b.role))) fail("Role must be owner, admin or viewer.", 400); patch.role = b.role; }
    if (Object.keys(patch).length) {
      const { error } = await this.sb.admin.from("app_users").update(patch).eq("id", id);
      if (error) dbFail(error);
    }
    return { ok: true };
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
    return { ok: true };
  }
}
