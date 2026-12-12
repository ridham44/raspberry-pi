// Dashboard login session: a signed cookie "<user>|<expiry ms>|<role>|<company id>|<company slug>|<user id>.<hmac>".
// The website's page guard (web/lib/auth.ts) reads only "<user>|<expiry>" and checks the same signature, so both
// accept each other's cookies. Older two-part cookies count as the built-in Work24 login (DASHBOARD_USER) only.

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

export type Role = "superadmin" | "owner" | "admin" | "viewer";
/** Who is logged in. userId is null for the built-in logins (SUPERADMIN_USER = Admin portal, DASHBOARD_USER = Work24). */
export type Session = { user: string; role: Role; companyId: string | null; companySlug: string | null; userId: string | null };

const ROLES: Role[] = ["superadmin", "owner", "admin", "viewer"];
const part = (v: string | null) => (v ? encodeURIComponent(v) : "-");
const unpart = (v: string | undefined) => (!v || v === "-" ? null : decodeURIComponent(v));

export async function createSession(s: Session, secret: string): Promise<{ value: string; maxAge: number }> {
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  const payload = [part(s.user), exp, s.role, part(s.companyId), part(s.companySlug), part(s.userId)].join("|");
  return { value: `${payload}.${await hmac(secret, payload)}`, maxAge: SESSION_DAYS * 86400 };
}

/** The session when the cookie is valid and not expired, else null. `builtinUser` = DASHBOARD_USER. */
export async function verifySession(value: string | undefined, secret: string | undefined, builtinUser?: string): Promise<Session | null> {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot < 0) return null;
  const payload = value.slice(0, dot), sig = value.slice(dot + 1);
  const [u, expStr, role, cid, slug, uid] = payload.split("|");
  const exp = Number(expStr), user = unpart(u);
  if (!user || !Number.isFinite(exp) || exp < Date.now()) return null;
  if (!(await safeEqual(sig, await hmac(secret, payload), secret))) return null;
  if (role === undefined)                      // a cookie from before companies: only the built-in Work24 login keeps it
    return builtinUser && user === builtinUser ? { user, role: "owner", companyId: null, companySlug: "work24", userId: null } : null;
  if (!ROLES.includes(role as Role)) return null;
  return { user, role: role as Role, companyId: unpart(cid), companySlug: unpart(slug), userId: unpart(uid) };
}

/** Reads one cookie from the raw Cookie header (no extra library needed). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
