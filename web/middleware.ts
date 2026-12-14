import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";

// Every page and API route needs a valid login session, except the login page/API and static files.
export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (pathname === "/admin/login") return NextResponse.next();          // the Admin portal's own sign-in page
  if (pathname.startsWith("/api/pc/")) return NextResponse.next();       // office PCs sign in with their own PC token (checked by the API)
  const user = await verifySession(req.cookies.get(SESSION_COOKIE)?.value, process.env.AUTH_SECRET);
  if (user) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "login required" }, { status: 401 });
  // Build the address from the request's own Host (or the proxy's X-Forwarded-Host): on a self-hosted server
  // req.nextUrl says "localhost", which would send remote browsers to a dead page.
  const host = req.headers.get("x-forwarded-host")?.split(",")[0].trim() || req.headers.get("host") || req.nextUrl.host;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim() || req.nextUrl.protocol.replace(":", "");
  const admin = pathname === "/admin" || pathname.startsWith("/admin/");
  const next = pathname === "/" || pathname === "/admin" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(new URL(`${admin ? "/admin/login" : "/login"}${next}`, `${proto}://${host}`));
}

export const config = {
  matcher: ["/((?!login|api/login|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webp|txt)$).*)"],
};
