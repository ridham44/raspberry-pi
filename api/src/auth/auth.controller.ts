import { Body, Controller, HttpCode, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { env } from "../common/config";
import { fail } from "../common/supabase.service";
import { Public } from "./auth.guard";
import { SESSION_COOKIE, createSession, safeEqual } from "./session";

/** HTTPS-only cookie when the site is reached over HTTPS (directly or behind a proxy that sets x-forwarded-proto).
 *  On a plain-HTTP office address a secure cookie would be dropped and login would fail. COOKIE_SECURE overrides. */
function cookieSecure(req: Request): boolean {
  if (env.cookieSecure === "true" || env.cookieSecure === "false") return env.cookieSecure === "true";
  const fwd = req.headers["x-forwarded-proto"];
  const proto = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0].trim() || req.protocol;
  return proto === "https";
}

@Controller()
export class AuthController {
  // POST /api/login {"username", "password"} -> sets the session cookie
  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: { username?: unknown; password?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { user: U, password: P, authSecret: S } = env;
    if (!U || !P || !S) fail("Login is not configured on the server.", 500);
    const user = String(body?.username ?? "").trim(), pass = String(body?.password ?? "");
    const ok = (await safeEqual(user, U, S)) && (await safeEqual(pass, P, S));
    if (!ok) {
      await new Promise((r) => setTimeout(r, 600));                   // slow down password guessing
      fail("Wrong username or password.", 401);
    }
    const s = await createSession(user, S);
    res.cookie(SESSION_COOKIE, s.value, { httpOnly: true, secure: cookieSecure(req), sameSite: "lax", path: "/", maxAge: s.maxAge * 1000 });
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
