// On Vercel the NestJS API (../api) runs inside the website as this one function, so the site needs no
// separate server: every /api/... request goes to the same Nest app as on the office server.
// The file name is deliberately unusual: a route name like [...path] clashed with real ?path= query values.
// server-api/ is the compiled API, copied in by `npm run deploy:vercel` (scripts/copy-api.mjs).
// On a server (Docker / Node) API_URL is set and next.config forwards /api/... there instead.
import type { NextApiRequest, NextApiResponse } from "next";

type Handler = (req: NextApiRequest, res: NextApiResponse) => void;
let app: Promise<Handler> | null = null;

function nest(): Promise<Handler> {
  return (app ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createApp } = require("../../server-api/app.factory");
    const a = await createApp();
    await a.init();
    return a.getHttpAdapter().getInstance() as Handler;
  })().catch((e) => { app = null; throw e; }));
}

export const config = { api: { bodyParser: false, externalResolver: true, responseLimit: false } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    // Next.js puts its own parsed query (with this file's route name in it) on req.query, which would hide the
    // real one from Nest; e.g. ?path=... (notification pictures) became the route parts. Let Express read the URL.
    delete (req as { query?: unknown }).query;
    (await nest())(req, res);
  } catch (e) {
    console.error("API failed to start:", e);
    res.status(500).json({ error: "The server could not start. Please try again in a minute." });
  }
}
