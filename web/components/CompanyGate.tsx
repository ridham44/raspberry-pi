"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { EmptyState } from "@/components/ui/Feedback";
import { buttonClass } from "@/components/ui/Button";
import { useMe } from "@/lib/me";
import { usePrefs } from "@/lib/prefs";

/** A company whose cameras are not connected yet sees a short notice instead of empty data pages (Account still works). */
export default function CompanyGate({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const path = usePathname() ?? "/";
  const { t } = usePrefs();
  if (!me || me.connected || path === "/account" || path === "/login") return <>{children}</>;
  return (
    <div className="card mx-auto mt-10 max-w-xl">
      <EmptyState icon="camera" title={t("notConnected")} description={t("notConnectedSub")}
        action={<Link href="/account" className={buttonClass("outline")}>{t("account")}</Link>} />
    </div>
  );
}
