"use client";
import { useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Card, CardHeader } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { usePrefs } from "@/lib/prefs";
import { ROLE_KEY, useMe } from "@/lib/me";

export default function AccountPage() {
  const { t } = usePrefs();
  const me = useMe();
  const toast = useToast();
  const [cur, setCur] = useState(""), [next, setNext] = useState(""), [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < 8) { toast("info", t("aShort")); return; }
    if (next !== again) { toast("info", t("aMismatch")); return; }
    setBusy(true);
    const r = await fetch("/api/me/password", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current: cur, next }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { toast("error", j.error ?? "Error"); return; }
    setCur(""); setNext(""); setAgain("");
    toast("success", t("aChanged"));
    if (me?.mustChangePassword) window.location.href = "/";             // first sign-in done: open the dashboard
  };

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3 text-sm first:border-t-0">
      <span className="text-muted">{label}</span><span className="font-medium">{value}</span>
    </div>);

  return (
    <div className="space-y-6">
      <PageHeader title={t("account")} icon="user" eyebrow={t("aEyebrow")} description={t("aDesc")} />
      {me?.mustChangePassword && (
        <div role="alert" className="flex items-start gap-3 rounded-xl bg-warn/10 p-4 text-sm ring-1 ring-warn/30">
          <Icon name="shield" size={18} className="mt-0.5 shrink-0 text-warn" />
          <div><p className="font-semibold">{t("aFirstTitle")}</p><p className="text-muted">{t("aFirstSub")}</p></div>
        </div>)}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={t("aEyebrow")} icon="user" />
          {!me ? <div className="space-y-2 px-5 pb-5"><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : (
            <div className="pb-2">
              {row(t("aUser"), me.username)}
              {row(t("aRole"), t(ROLE_KEY[me.role]))}
              {me.company && row(t("aCompany"), me.company.name)}
            </div>)}
        </Card>

        <Card>
          <CardHeader title={t("aChange")} icon="shield" />
          {me?.builtin ? <p className="flex items-start gap-2 px-5 pb-5 text-sm text-muted"><Icon name="info" size={15} className="mt-0.5 shrink-0" />{t("aBuiltin")}</p> : (
            <form onSubmit={save} className="space-y-4 px-5 pb-5">
              {([[me?.mustChangePassword ? t("aTemp") : t("aCurrent"), cur, setCur, "current-password"], [t("aNew"), next, setNext, "new-password"], [t("aConfirm"), again, setAgain, "new-password"]] as const)
                .map(([label, v, set, ac]) => (
                  <label key={label} className="block space-y-1.5 text-sm font-medium">{label}
                    <input type="password" value={v} onChange={(e) => set(e.target.value)} autoComplete={ac} required className="field w-full" />
                  </label>))}
              <p className="text-xs text-muted">{t("aShort")}</p>
              <Button type="submit" icon="check" loading={busy} disabled={!me}>{t("aChange")}</Button>
            </form>)}
        </Card>
      </div>
    </div>
  );
}
