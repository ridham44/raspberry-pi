"use client";
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Card, CardHeader } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { usePrefs } from "@/lib/prefs";

type Staff = { id: string; name: string; role?: string; photos: string[]; added: string };

/** A photo from the file picker / camera -> JPEG data URL, longest side at most 800 px (keeps uploads small). */
async function shrink(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.88);
}

export default function StaffPage() {
  const { t, lang } = usePrefs();
  const toast = useToast();
  const [list, setList] = useState<Staff[] | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/staff", { cache: "no-store" });
    if (r.ok) setList(((await r.json()) as { staff: Staff[] }).staff);
  }, []);
  useEffect(() => { load(); }, [load]);

  const pick = async (files: FileList | null) => {
    if (!files) return;
    const add = [...files].filter((f) => f.type.startsWith("image/"));
    if (photos.length + add.length > 5) { toast("info", t("sTooMany")); return; }
    setPhotos([...photos, ...(await Promise.all(add.map(shrink)))]);
  };

  const save = async () => {
    if (!name.trim()) { toast("info", t("sNeedName")); return; }
    if (!photos.length) { toast("info", t("sNeedPhoto")); return; }
    if (!consent) { toast("info", t("sNeedConsent")); return; }
    setBusy(true);
    const r = await fetch("/api/staff", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, role, consent, photos }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { toast("error", j.error ?? "Error"); return; }
    toast("success", t("sSaved"), name);
    setName(""); setRole(""); setPhotos([]); setConsent(false);
    load();
  };

  const remove = async (s: Staff) => {
    if (!window.confirm(t("sDeleteQ").replace("{name}", s.name))) return;
    const r = await fetch(`/api/staff/${s.id}`, { method: "DELETE" });
    if (r.ok) { toast("success", t("sRemoved"), s.name); load(); } else toast("error", "Error");
  };

  const field = "field w-full";
  return (
    <div className="space-y-6">
      <PageHeader title={t("staff")} icon="userCheck" eyebrow={t("sEyebrow")} description={t("sDesc")} />

      <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
        <Card>
          <CardHeader title={t("sAdd")} icon="user" />
          <div className="space-y-4 px-5 pb-5">
            <label className="block space-y-1.5 text-sm font-medium">{t("sName")}
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={field} autoComplete="off" />
            </label>
            <label className="block space-y-1.5 text-sm font-medium">{t("sRole")}
              <input value={role} onChange={(e) => setRole(e.target.value)} maxLength={80} className={field} autoComplete="off" />
            </label>
            <div className="space-y-2">
              <p className="text-sm font-medium">{t("sPhotos")}</p>
              <div className="flex flex-wrap gap-2">
                {photos.map((p, i) => (
                  <span key={i} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p} alt="" className="h-16 w-16 rounded-lg object-cover ring-1 ring-line" />
                    <button type="button" onClick={() => setPhotos(photos.filter((_, j) => j !== i))} aria-label={t("sDelete")}
                      className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-fg text-panel"><Icon name="x" size={11} /></button>
                  </span>))}
                {photos.length < 5 && (
                  <label className="grid h-16 w-16 cursor-pointer place-items-center rounded-lg border border-dashed border-line-strong text-faint hover:text-fg">
                    <Icon name="camera" size={18} />
                    <input type="file" accept="image/*" capture="user" multiple className="sr-only" onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
                  </label>)}
              </div>
            </div>
            <label className="flex items-start gap-2.5 text-[13px] text-muted">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
              {t("sConsent")}
            </label>
            <Button className="w-full" icon="check" loading={busy} onClick={save}>{busy ? t("sSaving") : t("sSave")}</Button>
            <p className="flex items-start gap-2 text-xs text-muted"><Icon name="shield" size={14} className="mt-px shrink-0" />{t("sPrivacy")}</p>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title={t("staff")} icon="users" count={list?.length || undefined} />
          {list === null ? <div className="space-y-2 px-5 pb-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
            : list.length === 0 ? <EmptyState icon="userCheck" title={t("sNone")} description={t("sNoneSub")} />
            : (
              <ul className={`grid gap-3 px-5 pb-5 sm:grid-cols-2 ${list.length > 10 ? "scroll-panel max-h-[65vh] overflow-y-auto" : ""}`}>
                {list.map((s) => (
                  <li key={s.id} className="flex items-center gap-3 rounded-xl p-3 ring-1 ring-line">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/staff/photo?f=${s.photos[0]}`} alt={s.name} className="h-12 w-12 rounded-full object-cover ring-1 ring-line" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{s.name}</p>
                      <p className="truncate text-xs text-muted">{s.role ? `${s.role} · ` : ""}{s.photos.length} {t("sPhotosN")} · {t("sAdded")}{" "}
                        {new Date(s.added).toLocaleDateString(lang === "gu" ? "gu-IN" : "en-IN", { day: "numeric", month: "short", year: "numeric" })}</p>
                    </div>
                    <Button size="sm" variant="ghost" icon="x" onClick={() => remove(s)} aria-label={`${t("sDelete")} ${s.name}`} />
                  </li>))}
              </ul>)}
        </Card>
      </div>
    </div>
  );
}
