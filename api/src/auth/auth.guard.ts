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

/** Every route needs a valid login session; disabled users and suspended companies are logged out within a minute. */
@Injectable()
export class AuthGuard implements CanActivate {
  private active = new Map<string, { ok: boolean; at: number }>();       // user id -> still allowed (60 s cache)

  constructor(private readonly reflector: Reflector, private readonly sb: SupabaseService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const meta = <T>(k: string) => this.reflector.getAllAndOverride<T>(k, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>(PUBLIC)) return true;
    const req = ctx.switchToHttp().getRequest<Request & { session?: Session }>();
    const s = await verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), env.authSecret, env.user);
    if (!s || !(await this.stillActive(s))) throw new HttpException({ error: "login required" }, 401);
    req.session = s;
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

  private async stillActive(s: Session): Promise<boolean> {
    if (!s.userId)                                                       // the built-in logins from the server settings
      return (s.role === "superadmin" && !!env.superUser && s.user === env.superUser)
        || (s.role === "owner" && s.companySlug === DATA_COMPANY && !!env.user && s.user === env.user);
    const c = this.active.get(s.userId);
    if (c && Date.now() - c.at < 60_000) return c.ok;
    const { data, error } = await this.sb.admin.from("app_users")
      .select("disabled, role, company:companies(status)").eq("id", s.userId).maybeSingle();
    if (error) return c?.ok ?? false;                                     // database hiccup: keep the last answer
    const company = (data as { company?: { status?: string } | null } | null)?.company;
    const ok = !!data && !data.disabled && data.role === s.role && (s.role === "superadmin" || company?.status === "active");
    this.active.set(s.userId, { ok, at: Date.now() });
    return ok;
  }
}
