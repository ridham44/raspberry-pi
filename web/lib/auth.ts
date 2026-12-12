// Dashboard login session: a signed cookie "<user>|<expiry ms>|<role>|<company>|...<hmac>" (made by the API, api/src/auth/session.ts).
// Pages only need to know the login is valid, so this reads just "<user>|<expiry>" and checks the signature.
// Uses Web Crypto so the same code runs in middleware (edge) and in API routes (node).
// Here only the page guard (middleware) checks the session; login / logout live in the NestJS API (api/src/auth),
// which signs the cookie with the same AUTH_SECRET.

export const SESSION_COOKIE = "niq_session";
export const SESSION_DAYS = 7;


const enc = new TextEncoder();

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two strings (compares their HMACs, so lengths never leak). */
export async function safeEqual(a: string, b: string, secret: string): Promise<boolean> {
  const [x, y] = await Promise.all([hmac(secret, a), hmac(secret, b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}


/** Returns the user name when the cookie is valid and not expired, else null. */
export async function verifySession(value: string | undefined, secret: string | undefined): Promise<string | null> {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot < 0) return null;
  const payload = value.slice(0, dot), sig = value.slice(dot + 1);
  const [user, expStr] = payload.split("|");
  const exp = Number(expStr);
  if (!user || !Number.isFinite(exp) || exp < Date.now()) return null;
  return (await safeEqual(sig, await hmac(secret, payload), secret)) ? user : null;
}
