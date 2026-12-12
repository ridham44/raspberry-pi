"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { EmptyState } from "@/components/ui/Feedback";
import { buttonClass } from "@/components/ui/Button";
import { useMe } from "@/lib/me";
import { usePrefs } from "@/lib/prefs";

/** Keeps each login in its own area:
 *  - the Admin portal login (super-admin) only uses /admin (it never opens camera data);
 *  - company logins cannot open /admin;
 *  - a company whose cameras are not connected yet sees a short notice instead of empty data pages. */
export default function CompanyGate({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const path = usePathname() ?? "/";
  const router = useRouter();
  const { t } = usePrefs();
  const adminArea = path === "/admin" || path.startsWith("/admin/");
  const superadmin = me?.role === "superadmin";
  const mustChange = !!me?.mustChangePassword && !superadmin;
  useEffect(() => { if (superadmin && !adminArea && path !== "/login") router.replace("/admin"); }, [superadmin, adminArea, path, router]);
  useEffect(() => { if (mustChange && path !== "/account") router.replace("/account"); }, [mustChange, path, router]);

  if (!me || path === "/login" || path === "/admin/login") return <>{children}</>;
  if (superadmin) return adminArea ? <>{children}</> : null;
  if (mustChange) return path === "/account" ? <>{children}</> : null;     // first sign-in: own password before anything else
  if (adminArea) return (
    <div className="card mx-auto mt-10 max-w-xl">
      <EmptyState icon="shield" title={t("adminPortal")} description={t("cNoAccess")}
        action={<Link href="/" className={buttonClass("outline")}>{t("dashboard")}</Link>} />
    </div>);
  if (me.connected || path === "/account") return <>{children}</>;
  return (
    <div className="card mx-auto mt-10 max-w-xl">
      <EmptyState icon="camera" title={t("notConnected")} description={t("notConnectedSub")}
        action={<Link href="/account" className={buttonClass("outline")}>{t("account")}</Link>} />
    </div>
  );
}
