// Dashboard login session: a signed cookie "<user>|<expiry ms>.<hmac>" (same format as web/lib/auth.ts, so a
// session made here is accepted by the website's page guard and the other way round).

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

export async function createSession(user: string, secret: string): Promise<{ value: string; maxAge: number }> {
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  const payload = `${user}|${exp}`;
  return { value: `${payload}.${await hmac(secret, payload)}`, maxAge: SESSION_DAYS * 86400 };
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

/** Reads one cookie from the raw Cookie header (no extra library needed). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
