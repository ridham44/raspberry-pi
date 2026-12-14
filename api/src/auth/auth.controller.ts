import { Body, Controller, Get, HttpCode, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { env } from "../common/config";
import { SupabaseService, fail } from "../common/supabase.service";
import { CompanyService } from "../company/company.service";
import { AnyCompany, Me, Public, forgetUser } from "./auth.guard";
import { type Role, type Session, SESSION_COOKIE, createSession, safeEqual } from "./session";

/** HTTPS-only cookie when the site is reached over HTTPS (directly or behind a proxy that sets x-forwarded-proto).
 *  On a plain-HTTP office address a secure cookie would be dropped and login would fail. COOKIE_SECURE overrides. */
function cookieSecure(req: Request): boolean {
  if (env.cookieSecure === "true" || env.cookieSecure === "false") return env.cookieSecure === "true";
  const fwd = req.headers["x-forwarded-proto"];
  const proto = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0].trim() || req.protocol;
  return proto === "https";
}

type LoginRow = { user_id: string; username: string; role: Role; company_id: string | null; company_slug: string | null; company_name: string | null };

@Controller()
export class AuthController {
  constructor(private readonly sb: SupabaseService, private readonly co: CompanyService) {}

  // POST /api/login {"username", "password", "portal"?: "admin"} -> sets the session cookie. Checked in this order:
  //   SUPERADMIN_USER / SUPERADMIN_PASSWORD  -> the Admin portal (companies; no camera data)
  //   DASHBOARD_USER / DASHBOARD_PASSWORD    -> Work24's own login (our cameras)
  //   company logins in the database (check_login, bcrypt)
  // The Admin portal's login page sends portal "admin" and accepts only the Admin portal login.
  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: { username?: unknown; password?: unknown; portal?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { user: U, password: P, superUser: SU, superPassword: SP, authSecret: S } = env;
    if (!S) fail("Login is not configured on the server.", 500);
    const user = String(body?.username ?? "").trim(), pass = String(body?.password ?? "");
    const match = async (u: string, p: string) => !!u && !!p && (await safeEqual(user, u, S!)) && (await safeEqual(pass, p, S!));
    let session: Session | null = null;
    if (await match(SU, SP))
      session = { user: SU, role: "superadmin", companyId: null, companySlug: null, userId: null };
    else if (body?.portal === "admin") session = null;                  // the Admin portal takes no other login
    else if (await match(U, P)) {
      const { data } = await this.sb.admin.from("companies").select("id").eq("slug", "work24").maybeSingle();
      session = { user: U, role: "owner", companyId: data?.id ?? null, companySlug: "work24", userId: null };
    } else if (user && pass && user.length <= 40 && pass.length <= 200) {
      const { data, error } = await this.sb.admin.rpc("check_login", { p_username: user, p_password: pass });
      if (error) fail("Login is not available right now. Please try again in a minute.", 503);
      const row = (data as LoginRow[] | null)?.[0];
      if (row) session = { user: row.username, role: row.role, companyId: row.company_id, companySlug: row.company_slug, userId: row.user_id };
    }
    if (!session) {
      await new Promise((r) => setTimeout(r, 600));                   // slow down password guessing
      fail("Wrong username or password.", 401);
    }
    const c = await createSession(session, S!);
    res.cookie(SESSION_COOKIE, c.value, { httpOnly: true, secure: cookieSecure(req), sameSite: "lax", path: "/", maxAge: c.maxAge * 1000 });
    return { ok: true, role: session.role };
  }

  // GET /api/me -> who is logged in: {username, role, builtin, company: {id, slug, name} | null, mustChangePassword}
  @AnyCompany()
  @Get("me")
  async me(@Me() s: Session) {
    let company: { id: string; slug: string; name: string } | null = null;
    if (s.companyId || s.companySlug) {
      const q = this.sb.admin.from("companies").select("id, slug, name");
      const { data } = await (s.companyId ? q.eq("id", s.companyId) : q.eq("slug", s.companySlug!)).maybeSingle();
      company = data ?? (s.companySlug === "work24" ? { id: "", slug: "work24", name: "Work24" } : null);
    }
    let mustChangePassword = false;
    if (s.userId) {
      const { data } = await this.sb.admin.from("app_users").select("must_change_password").eq("id", s.userId).maybeSingle();
      mustChangePassword = !!data?.must_change_password;
    }
    // connected = the company's office PC has sent at least one camera
    const connected = s.role !== "superadmin" && !!company && (await this.co.overview(s)).cameras.length > 0;
    return { username: s.user, role: s.role, builtin: !s.userId, company, mustChangePassword, connected };
  }

  // POST /api/me/password {"current", "next"} -> changes the logged-in user's own password (also ends "must change")
  @AnyCompany()
  @Post("me/password")
  @HttpCode(200)
  async password(@Me() s: Session, @Body() b: { current?: unknown; next?: unknown }) {
    if (!s.userId) fail("This login's password is set in the server settings, not here.", 400);
    const current = String(b?.current ?? ""), next = String(b?.next ?? "");
    if (next.length < 8 || next.length > 200) fail("The new password must be at least 8 characters.", 400);
    if (next === current) fail("Choose a new password, different from the current one.", 400);
    const { data } = await this.sb.admin.rpc("check_login", { p_username: s.user, p_password: current });
    if (!(data as LoginRow[] | null)?.length) {
      await new Promise((r) => setTimeout(r, 600));
      fail("Your current password is not correct.", 400);
    }
    const { error } = await this.sb.admin.rpc("set_password", { p_user: s.userId, p_password: next });
    if (error) fail("The password could not be changed. Please try again.", 500);
    await this.sb.admin.from("app_users").update({ must_change_password: false }).eq("id", s.userId);
    forgetUser(s.userId!);
    return { ok: true };
  }

  // POST /api/logout -> clears the session cookie
  @Public()
  @Post("logout")
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.cookie(SESSION_COOKIE, "", { httpOnly: true, secure: cookieSecure(req), sameSite: "lax", path: "/", maxAge: 0 });
    return { ok: true };
  }
}
