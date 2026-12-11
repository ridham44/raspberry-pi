import { NextResponse } from "next/server";
import { SESSION_COOKIE, cookieSecure, createSession, safeEqual } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { DASHBOARD_USER: U, DASHBOARD_PASSWORD: P, AUTH_SECRET: S } = process.env;
  if (!U || !P || !S) return NextResponse.json({ error: "Login is not configured on the server." }, { status: 500 });
  const body = await req.json().catch(() => ({}));
  const user = String(body.username ?? "").trim(), pass = String(body.password ?? "");
  const ok = (await safeEqual(user, U, S)) && (await safeEqual(pass, P, S));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 600));                   // slow down password guessing
    return NextResponse.json({ error: "Wrong username or password." }, { status: 401 });
  }
  const s = await createSession(user, S);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, s.value, { httpOnly: true, secure: cookieSecure(req), sameSite: "lax", path: "/", maxAge: s.maxAge });
  return res;
}
