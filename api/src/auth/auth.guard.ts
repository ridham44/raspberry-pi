import { CanActivate, ExecutionContext, HttpException, Injectable, SetMetadata, createParamDecorator } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { env } from "../common/config";
import { SupabaseService } from "../common/supabase.service";
import { type Role, type Session, SESSION_COOKIE, readCookie, verifySession } from "./session";

const PUBLIC = "public", ROLES = "roles", ANY_COMPANY = "any_company";
/** Routes anyone may call (only login / logout / health). */
export const Public = () => SetMetadata(PUBLIC, true);
/** Only these roles may call the route (e.g. @Roles("superadmin")). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
/** Routes every logged-in company may use before its own cameras are connected (account, own password). */
export const AnyCompany = () => SetMetadata(ANY_COMPANY, true);
/** The logged-in user's session in a controller: `me(@Me() s: Session)`. */
export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext) => (ctx.switchToHttp().getRequest<Request & { session?: Session }>()).session);

/** Until data is filtered per company (step 4), camera data is Work24's: other companies only get their account. */
const DATA_COMPANY = "work24";

type Status = { ok: boolean; mustChange: boolean; at: number };
const active = new Map<string, Status>();                                // user id -> still allowed (60 s cache)
/** Drop a login's cached status (after it changed its password, or an admin changed it). */
export const forgetUser = (id: string) => active.delete(id);

/** Every route needs a valid login session; disabled users and suspended companies are logged out within a minute.
 *  A login that must change its password (new login, or reset by an admin) can only use its account until it does. */
@Injectable()
export class AuthGuard implements CanActivate {

  constructor(private readonly reflector: Reflector, private readonly sb: SupabaseService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const meta = <T>(k: string) => this.reflector.getAllAndOverride<T>(k, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>(PUBLIC)) return true;
    const req = ctx.switchToHttp().getRequest<Request & { session?: Session }>();
    const s = await verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), env.authSecret, env.user);
    const st = s ? await this.status(s) : null;
    if (!s || !st?.ok) throw new HttpException({ error: "login required" }, 401);
    req.session = s;
    if (st.mustChange && !meta<boolean>(ANY_COMPANY))
      throw new HttpException({ error: "Please choose your own password first.", code: "must_change_password" }, 403);
    const roles = meta<Role[]>(ROLES);
    if (roles) {
      if (!roles.includes(s.role)) throw new HttpException({ error: "You do not have access to this." }, 403);
      return true;
    }
    if (meta<boolean>(ANY_COMPANY)) return true;
    // camera data: the Admin portal manages companies but never opens their footage or reports
    if (s.role === "superadmin") throw new HttpException({ error: "The Admin portal does not open camera data.", code: "admin_only" }, 403);
    if (s.companySlug !== DATA_COMPANY)
      throw new HttpException({ error: "Your company's cameras are not connected yet.", code: "not_connected" }, 403);
    return true;
  }

  /** Is this login still allowed, and must it change its password? Built-in logins never need to. */
  async status(s: Session): Promise<Status> {
    if (!s.userId) {                                                     // the built-in logins from the server settings
      const ok = (s.role === "superadmin" && !!env.superUser && s.user === env.superUser)
        || (s.role === "owner" && s.companySlug === DATA_COMPANY && !!env.user && s.user === env.user);
      return { ok, mustChange: false, at: Date.now() };
    }
    const c = active.get(s.userId);
    if (c && Date.now() - c.at < 60_000) return c;
    const { data, error } = await this.sb.admin.from("app_users")
      .select("*, company:companies(status)").eq("id", s.userId).maybeSingle();
    if (error) return c ?? { ok: false, mustChange: false, at: 0 };      // database hiccup: keep the last answer
    const company = (data as { company?: { status?: string } | null } | null)?.company;
    const ok = !!data && !data.disabled && data.role === s.role && (s.role === "superadmin" || company?.status === "active");
    const st = { ok, mustChange: !!data?.must_change_password, at: Date.now() };
    active.set(s.userId, st);
    return st;
  }
}
