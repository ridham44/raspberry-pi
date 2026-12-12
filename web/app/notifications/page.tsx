"use client";
import { useEffect, useMemo, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { MetaChip } from "@/components/StatusPill";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { usePrefs } from "@/lib/prefs";
import { useToast } from "@/components/ui/Toast";
import { KIND, snapshotUrl, useNotifications, type Kind, type Notice } from "@/lib/notifications";

const TZ = "Asia/Kolkata";
const istDay = (ts: number) => new Date(ts * 1000).toLocaleDateString("en-CA", { timeZone: TZ });
const TONE = { bad: "bg-bad/10 text-bad ring-bad/25", warn: "bg-warn/10 text-warn ring-warn/25", accent: "bg-accent/10 text-accent ring-accent/25" };

export default function NotificationsPage() {
  const { t, lang } = usePrefs();
  const { list, markSeen, drop } = useNotifications();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<"all" | Kind>("all");
  const [day, setDay] = useState<string>("");
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const [open, setOpen] = useState<Notice | null>(null);

  useEffect(() => { setPerm(typeof Notification === "undefined" ? "unsupported" : Notification.permission); }, []);
  useEffect(() => { if (list) markSeen(); }, [list, markSeen]);
  // opened from a desktop pop-up: /notifications?open=<id> shows that snapshot
  useEffect(() => {
    if (!list) return;
    const id = new URLSearchParams(window.location.search).get("open");
    if (!id) return;
    const a = list.find((x) => x.id === id);
    if (a) setOpen(a);
    window.history.replaceState(null, "", "/notifications");
  }, [list]);

  const today = istDay(Date.now() / 1000);
  const shown = useMemo(() => (list ?? []).filter((a) => (kind === "all" || a.kind === kind) && (!day || istDay(a.ts) === day)), [list, kind, day]);
  const count = (k: Kind) => (list ?? []).filter((a) => a.kind === k && (!day || istDay(a.ts) === day)).length;
  const fmt = (a: Notice) => new Date(a.ts * 1000).toLocaleString(lang === "gu" ? "gu-IN" : "en-IN",
    { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const title = (a: Notice) => t(KIND[a.kind]?.title ?? "nNewToast").replace("{cam}", a.camera);
  const img = snapshotUrl;

  // Clear one: its record and snapshot are deleted on the server
  const clearOne = async (a: Notice) => {
    const r = await fetch(`/api/notifications/${encodeURIComponent(a.id)}`, { method: "DELETE" });
    if (!r.ok) { toast("error", "Error"); return; }
    drop([a.id]);
    if (open?.id === a.id) setOpen(null);
    toast("success", t("nCleared"));
  };
  // Clear all: everything matching the current filters (kind / day)
  const clearAll = async () => {
    if (!shown.length || !window.confirm(t("nClearAllQ").replace("{n}", String(shown.length)))) return;
    setBusy(true);
    const qs = new URLSearchParams({ ...(kind !== "all" ? { kind } : {}), ...(day ? { day } : {}) }).toString();
    const r = await fetch(`/api/notifications${qs ? `?${qs}` : ""}`, { method: "DELETE" });
    setBusy(false);
    if (!r.ok) { toast("error", "Error"); return; }
    drop(kind === "all" && !day ? "all" : shown.map((a) => a.id));
    toast("success", t("nCleared"));
  };

  const ask = async () => {
    if (typeof Notification === "undefined") return;
    setPerm(await Notification.requestPermission());
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("notifications")} icon="bell" eyebrow={t("nEyebrow")} description={t("nDesc")}
        actions={<>
          <label className="sr-only" htmlFor="nday">{t("day")}</label>
          <input id="nday" type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} className="field num" />
          {day && <Button variant="ghost" onClick={() => setDay("")}>{t("nAll")}</Button>}
          {shown.length > 0 && <Button variant="outline" icon="trash" loading={busy} onClick={clearAll}>{t("nClearAll")}</Button>}
          {perm !== "unsupported" && (perm === "granted"
            ? <MetaChip><Icon name="check" size={13} />{t("nEnabled")}</MetaChip>
            : perm === "denied" ? <MetaChip tone="bad">{t("nBlocked")}</MetaChip>
            : <Button variant="outline" icon="bell" onClick={ask}>{t("nEnable")}</Button>)}
        </>}
        meta={<>
          <MetaChip><Icon name="bell" size={13} />{t("nToday")}: {(list ?? []).filter((a) => istDay(a.ts) === today).length}</MetaChip>
          <MetaChip><Icon name="layers" size={13} />{t("nTotal")}: {(list ?? []).length}</MetaChip>
        </>} />

      <div role="tablist" aria-label={t("notifications")} className="flex flex-wrap gap-2">
        {(["all", "fire", "fall", "smoking", "unknown_person"] as const).map((k) => {
          const on = kind === k;
          return (
            <button key={k} role="tab" aria-selected={on} type="button" onClick={() => setKind(k)}
              className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium ring-1 transition-colors ${
                on ? "bg-accent text-accent-fg ring-accent" : "bg-panel text-muted ring-line hover:text-fg"}`}>
              {k !== "all" && <Icon name={KIND[k].icon} size={14} />}
              {k === "all" ? t("nAll") : t(KIND[k].label)}
              {k !== "all" && <span className={`num rounded-full px-1.5 text-xs ${on ? "bg-white/20" : "bg-subtle"}`}>{count(k)}</span>}
            </button>);
        })}
      </div>

      {list === null ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-64" />)}</div>
      ) : shown.length === 0 ? (
        <div className="card"><EmptyState icon="checkCircle" title={t("nNone")} description={t("nNoneSub")} /></div>
      ) : (
        <div className={`grid gap-4 sm:grid-cols-2 xl:grid-cols-3 ${shown.length > 9 ? "scroll-panel max-h-[75vh] overflow-y-auto pr-1" : ""}`}>
          {shown.map((a) => {
            const k = KIND[a.kind] ?? KIND.unknown_person;
            const src = img(a);
            return (
              <div key={a.id} className="card group relative overflow-hidden transition-shadow hover:shadow-md">
              <button type="button" onClick={() => setOpen(a)} className="block w-full text-left">
                <div className="relative aspect-video bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {src ? <img src={src} alt={title(a)} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
                    : <div className="absolute inset-0 grid place-items-center text-white/50"><Icon name={k.icon} size={32} /></div>}
                  <span className={`absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 backdrop-blur ${TONE[k.tone]} bg-panel/90`}>
                    <Icon name={k.icon} size={12} />{t(k.label)}</span>
                </div>
                <div className="space-y-1 p-4">
                  <p className="text-sm font-semibold leading-snug">{title(a)}</p>
                  <p className="flex items-center gap-1.5 text-xs text-muted"><Icon name="clock" size={12} />{fmt(a)} · {a.camera}</p>
                </div>
              </button>
              <button type="button" onClick={() => clearOne(a)} aria-label={`${t("nClear")}: ${title(a)}`} title={t("nClear")}
                className="absolute right-2.5 top-2.5 grid h-8 w-8 place-items-center rounded-full bg-panel/90 text-muted ring-1 ring-line backdrop-blur hover:text-bad">
                <Icon name="trash" size={14} /></button>
              </div>);
          })}
        </div>
      )}

      <p className="flex items-start gap-2 text-xs text-muted"><Icon name="info" size={14} className="mt-px" />{t("nOff")}</p>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={title(open)} onClick={() => setOpen(null)}>
          <div className="card w-full max-w-3xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 border-b border-line px-5 py-3">
              <h2 className="flex-1 text-[15px] font-semibold">{title(open)}</h2>
              <Button size="sm" variant="outline" icon="trash" onClick={() => clearOne(open)}>{t("nClear")}</Button>
              <Button size="sm" variant="ghost" icon="x" onClick={() => setOpen(null)} aria-label={t("close")} />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {img(open) && <img src={img(open)!} alt={title(open)} className="w-full bg-black object-contain" />}
            <p className="px-5 py-3 text-sm text-muted">{fmt(open)} · {open.camera}{open.detail ? ` · ${open.detail}` : ""}
              <span className="block text-xs text-faint">{t("nSnapshot")}</span></p>
          </div>
        </div>
      )}
    </div>
  );
}
