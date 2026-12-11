// The gateway's web endpoints (same as nvr_gateway.py), reached by the website through the tunnel:
//   GET /api/cams                    camera list, AI state, picture age, free memory
//   GET /snap/<key>.jpg              latest still picture of a camera
//   GET /ai/<key>/video | raw        AI view of a processed camera (MJPEG, passed through from its AI process)
//   GET /ai/<key>/person/<id>.jpg    live cropped photo of one person (dashboard cards)
import { All, Controller, Get, Param, Res } from "@nestjs/common";
import type { Response } from "express";
import * as http from "node:http";
import { GatewayService, memAvailableMb } from "./gateway.service";

function head(res: Response, code: number, ctype: string) {
  res.status(code).set({ "Content-Type": ctype, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
}

@Controller()
export class GatewayController {
  constructor(private readonly gw: GatewayService) {}

  @Get("api/cams")
  cams(@Res() res: Response) {
    const st = this.gw.aiState(), now = Date.now() / 1000;
    const out = this.gw.cams.map((c) => {
      const s = this.gw.snaps.get(c.key)!;
      return { key: c.key, name: c.name, device: c.device, ai: st[c.key] ?? false, can_ai: !!c.units?.length,
        snap_age: s.t ? Math.round((now - s.t) * 10) / 10 : null, snap_err: s.err, has_snap: !!c.snapshot };
    });
    head(res, 200, "application/json");
    res.end(JSON.stringify({ cams: out, max_ai: this.gw.maxAi, mem_free_mb: memAvailableMb(), temp: null }));
  }

  @Get("snap/:file")
  snap(@Param("file") file: string, @Res() res: Response) {
    const s = file.endsWith(".jpg") ? this.gw.snaps.get(file.slice(0, -4)) : undefined;
    if (!s?.jpg) { head(res, 404, "text/plain"); res.end("no picture yet"); return; }
    head(res, 200, "image/jpeg");
    res.end(s.jpg);
  }

  @Get("ai/:key/:what")
  ai(@Param("key") key: string, @Param("what") what: string, @Res() res: Response) {
    this.proxy(key, what === "video" || what === "raw" ? what : null, res);
  }

  @Get("ai/:key/person/:file")
  person(@Param("key") key: string, @Param("file") file: string, @Res() res: Response) {
    this.proxy(key, /^\d+\.jpg$/.test(file) ? `person/${file}` : null, res);
  }

  @All("*path")
  notFound(@Res() res: Response) {
    head(res, 404, "text/plain");
    res.end();
  }

  /** Pass the AI process's stream through until either side closes. */
  private proxy(key: string, sub: string | null, res: Response) {
    const c = this.gw.byKey.get(key);
    if (!c?.port || !sub) { head(res, 404, "text/plain"); res.end(); return; }
    const up = http.get({ host: "127.0.0.1", port: c.port, path: `/${sub}`, timeout: 10_000 }, (r) => {
      head(res, 200, r.headers["content-type"] ?? "multipart/x-mixed-replace");
      r.pipe(res);
      r.on("error", () => res.end());
    });
    const fail = () => {
      if (!res.headersSent) { head(res, 503, "text/plain"); res.end("AI not running on this camera"); } else res.end();
    };
    up.on("timeout", () => up.destroy(new Error("timed out")));
    up.on("error", fail);
    res.on("close", () => up.destroy());
  }
}
