// The setup page of the office PC: GET /setup (page) and POST /setup/api/... (what the page calls).
// It writes passwords and the PC token, so it is only for someone sitting at THIS PC:
//   - the connection must come from the PC itself (127.0.0.1 / ::1), AND
//   - it must not have come through the tunnel (cloudflared connects from 127.0.0.1 too, but adds forwarding headers), AND
//   - the Host must be localhost / 127.0.0.1 (stops DNS-rebinding tricks from web pages), AND
//   - POSTs need the page's own header and, if the browser sends an Origin, it must be this PC.
import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, HttpCode, Post, Res, UseGuards, Injectable } from "@nestjs/common";
import type { Response } from "express";
import type { Request } from "express";
import { SETUP_PAGE } from "./page";
import { SetupError, SetupService } from "./setup.service";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const FORWARDED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "cf-connecting-ip", "cf-ray", "cf-visitor", "true-client-ip", "x-real-ip"];
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** True when the request really comes from a browser on this PC. Exported for tests. */
export function isLocalRequest(req: { socket: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined>; method?: string }): boolean {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return false;
  if (FORWARDED.some((h) => req.headers[h] !== undefined)) return false;
  if (!LOCAL_HOST.test(String(req.headers.host ?? ""))) return false;
  if (req.method && req.method !== "GET") {
    if (req.headers["x-netraiq-setup"] !== "1") return false;
    const origin = req.headers.origin;
    if (origin !== undefined) { try { if (!LOCAL_HOST.test(new URL(String(origin)).host)) return false; } catch { return false; } }
  }
  return true;
}

@Injectable()
class LocalOnly implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    if (!isLocalRequest(ctx.switchToHttp().getRequest<Request>())) throw new ForbiddenException("The setup page can only be opened on the office PC itself.");
    return true;
  }
}

/** Setup errors are written for the person at the PC: send them back as plain 400s. */
async function run<T>(f: () => Promise<T> | T): Promise<T | { error: string }> {
  try { return await f(); } catch (e) {
    if (e instanceof SetupError) return { error: e.message };
    throw e;
  }
}

@UseGuards(LocalOnly)
@Controller("setup")
export class SetupController {
  constructor(private readonly s: SetupService) {}

  @Get()
  page(@Res() res: Response) {
    res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'" });
    res.send(SETUP_PAGE);
  }

  @Get("api/status")
  status() { return this.s.status(); }

  @Post("api/login/test") @HttpCode(200)
  async loginTest(@Body() b: { server?: unknown; token?: unknown }) {
    return run(async () => { const h = await this.s.hello(b?.server, b?.token); return { company: h.company, pc: h.pc, cameras: h.cameras }; });
  }

  @Post("api/login/save") @HttpCode(200)
  async loginSave(@Body() b: { server?: unknown; token?: unknown }) { return run(() => this.s.saveLogin(b?.server, b?.token)); }

  @Post("api/wifi") @HttpCode(200)
  async wifi(@Body() b: { ssid?: unknown; password?: unknown; security?: unknown }) { return run(() => this.s.wifi(b?.ssid, b?.password, b?.security)); }

  @Post("api/camera/test") @HttpCode(200)
  async cameraTest(@Body() b: Record<string, unknown>) { return run(() => this.s.testCamera(b)); }

  @Post("api/camera/save") @HttpCode(200)
  async cameraSave(@Body() b: Record<string, unknown>) { return run(() => this.s.addCamera(b)); }

  @Post("api/camera/remove") @HttpCode(200)
  async cameraRemove(@Body() b: { key?: unknown }) { return run(() => this.s.removeCamera(b?.key)); }
}
