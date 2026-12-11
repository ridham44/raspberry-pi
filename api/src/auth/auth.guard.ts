import { CanActivate, ExecutionContext, HttpException, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { env } from "../common/config";
import { SESSION_COOKIE, readCookie, verifySession } from "./session";

const PUBLIC = "public";
/** Routes anyone may call (only login / logout). */
export const Public = () => SetMetadata(PUBLIC, true);

/** Every route needs a valid login session, like the website's middleware. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const user = await verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), env.authSecret);
    if (!user) throw new HttpException({ error: "login required" }, 401);
    return true;
  }
}
