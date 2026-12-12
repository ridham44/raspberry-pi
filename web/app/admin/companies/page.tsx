"use client";
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import { Card, CardHeader, TableWrap } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { usePrefs } from "@/lib/prefs";
import { ROLE_KEY, useMe, type Role } from "@/lib/me";
import { ago } from "@/lib/format";
import { call, type Company } from "@/lib/admin";

type User = { id: string; username: string; role: Role; disabled: boolean; last_login: string | null; created_at: string };

/** 12 readable characters (no 0/O, 1/l), from the browser's secure random generator. */
function makePassword() {
  const a = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => a[n % a.length]).join("");
}
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31);

export default function CompaniesPage() {
  const { t, lang } = usePrefs();
  const me = useMe();
  const toast = useToast();
  const [list, setList] = useState<Company[] | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [open, setOpen] = useState<Company | null>(null);
  const isSuper = me?.role === "superadmin";

  const load = useCallback(async () => {
    try { setList((await call("/api/admin/companies")).companies); } catch (e) { toast("error", (e as Error).message); }
  }, [toast]);
  useEffect(() => { if (isSuper) load(); }, [isSuper, load]);
  useEffect(() => {                                      // from the Overview: /admin/companies?open=<id>
    const id = new URLSearchParams(window.location.search).get("open");
    const c = id && list?.find((x) => x.id === id);
    if (c) { setOpen(c); window.history.replaceState(null, "", "/admin/companies"); }
  }, [list]);

  if (me && !isSuper) return <div className="card"><EmptyState icon="shield" title={t("companies")} description={t("cNoAccess")} /></div>;

  const rename = async (c: Company) => {
    const name = window.prompt(`${t("cEdit")}: ${t("cName")}`, c.name)?.trim();
    if (!name || name === c.name) return;
    try { await call(`/api/admin/companies/${c.id}`, "PATCH", { name }); toast("success", t("uSaved")); load(); }
    catch (e) { toast("error", (e as Error).message); }
  };
  const remove = async (c: Company) => {
    if (!window.confirm(t("cDeleteQ").replace("{name}", c.name))) return;
    const typed = window.prompt(t("cDeleteType").replace("{slug}", c.slug))?.trim();
    if (typed !== c.slug) { if (typed !== undefined) toast("info", t("cDeleteWrong")); return; }
    try {
      await call(`/api/admin/companies/${c.id}`, "DELETE", { confirm: typed });
      toast("success", t("cDeleted"), c.name);
      if (open?.id === c.id) setOpen(null);
      load();
    } catch (e) { toast("error", (e as Error).message); }
  };
  const setStatus = async (c: Company) => {
    const next = c.status === "active" ? "suspended" : "active";
    if (next === "suspended" && !window.confirm(t("cSuspendQ").replace("{name}", c.name))) return;
    try { await call(`/api/admin/companies/${c.id}`, "PATCH", { status: next }); toast("success", t("uSaved")); load(); }
    catch (e) { toast("error", (e as Error).message); }
  };
  const date = (s: string) => new Date(s).toLocaleDateString(lang === "gu" ? "gu-IN" : "en-IN", { day: "numeric", month: "short", year: "numeric" });

  return (
    <div className="space-y-6">
      <PageHeader title={t("companies")} icon="layers" eyebrow={t("cEyebrow")} description={t("cDesc")}
        actions={<Button icon={showNew ? "x" : "check"} variant={showNew ? "ghost" : "primary"} onClick={() => setShowNew(!showNew)}>{showNew ? t("close") : t("cNew")}</Button>} />

      {showNew && <NewCompany onDone={() => { setShowNew(false); load(); }} />}

      <Card className="overflow-hidden">
        <CardHeader title={t("companies")} icon="layers" count={list?.length || undefined} />
        {list === null ? <div className="space-y-2 px-5 pb-5">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : list.length === 0 ? <EmptyState icon="layers" title={t("cNone")} />
          : (
            <TableWrap minWidth={980} maxHeight="max-h-[60vh]">
              <table className="data-table">
                <thead><tr>
                  <th>{t("cName")}</th><th>{t("cStatus")}</th><th className="r">{t("cUsers")}</th><th className="r">{t("cCameras")}</th>
                  <th className="r">{t("cPcs")}</th><th>{t("cLastData")}</th><th>{t("cCreatedAt")}</th><th className="r" /></tr></thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id}>
                      <td><span className="font-medium">{c.name}</span><span className="block text-xs text-muted">{c.slug}</span></td>
                      <td><span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${c.status === "active"
                        ? "bg-good/10 text-good ring-good/25" : "bg-bad/10 text-bad ring-bad/25"}`}>{c.status === "active" ? t("cActive") : t("cSuspended")}</span></td>
                      <td className="r num">{c.users}</td>
                      <td className="r num">{c.cameras}{c.cameras ? <span className="block text-xs text-muted">{c.cameras_live} {t("cLive")}</span> : null}</td>
                      <td className="r num">{c.pcs}{c.pcs ? <span className="block text-xs text-muted">{c.pcs_online} {t("online")}</span> : null}</td>
                      <td className="text-muted">{c.last_seen ? ago(c.last_seen, Date.now()) : t("cNever")}</td>
                      <td className="text-muted">{date(c.created_at)}</td>
                      <td className="r whitespace-nowrap">
                        <Button size="sm" variant="ghost" icon="users" onClick={() => setOpen(c)}>{t("cUsers")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => rename(c)}>{t("cEdit")}</Button>
                        {c.slug !== "work24" && <Button size="sm" variant="ghost" onClick={() => setStatus(c)}>{c.status === "active" ? t("cSuspend") : t("cActivate")}</Button>}
                        {c.slug !== "work24" && <Button size="sm" variant="ghost" icon="trash" onClick={() => remove(c)} aria-label={`${t("cDelete")} ${c.name}`} className="text-bad" />}
                      </td>
                    </tr>))}
                </tbody>
              </table>
            </TableWrap>)}
      </Card>

      {open && <Logins company={open} onClose={() => { setOpen(null); load(); }} />}
    </div>
  );
}

function NewCompany({ onDone }: { onDone: () => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [name, setName] = useState(""), [slug, setSlug] = useState(""), [slugEdited, setSlugEdited] = useState(false);
  const [username, setUsername] = useState(""), [password, setPassword] = useState(makePassword());
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ name: string; username: string; password: string } | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await call("/api/admin/companies", "POST", { name, slug, username, password });
      setMade({ name, username, password });
      toast("success", t("cCreated"), name);
    } catch (err) { toast("error", (err as Error).message); }
    setBusy(false);
  };

  if (made) return (
    <Card>
      <CardHeader title={`${t("cCreated")}: ${made.name}`} icon="checkCircle" />
      <div className="space-y-3 px-5 pb-5 text-sm">
        <p className="text-muted">{t("cHandOver")}</p>
        <div className="rounded-xl bg-subtle p-4 font-mono text-[13px]">
          <p>{t("aUser")}: <b>{made.username}</b></p><p>{t("cPassword")}: <b>{made.password}</b></p>
        </div>
        <Button icon="check" onClick={onDone}>{t("close")}</Button>
      </div>
    </Card>);

  const field = "field w-full";
  return (
    <Card>
      <CardHeader title={t("cNew")} icon="layers" />
      <form onSubmit={create} className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium">{t("cName")}
          <input value={name} required maxLength={80} className={field} autoComplete="off"
            onChange={(e) => { setName(e.target.value); if (!slugEdited) setSlug(slugify(e.target.value)); }} /></label>
        <label className="space-y-1.5 text-sm font-medium">{t("cSlug")} <span className="font-normal text-muted">({t("cSlugHint")})</span>
          <input value={slug} required pattern="[a-z0-9][a-z0-9-]{1,30}" className={`${field} num`} autoComplete="off"
            onChange={(e) => { setSlug(e.target.value.toLowerCase()); setSlugEdited(true); }} /></label>
        <label className="space-y-1.5 text-sm font-medium">{t("cOwner")}
          <input value={username} required pattern="[A-Za-z0-9._@\-]{3,40}" className={field} autoComplete="off"
            onChange={(e) => setUsername(e.target.value)} /></label>
        <label className="space-y-1.5 text-sm font-medium">{t("cPassword")}
          <span className="flex gap-2">
            <input value={password} required minLength={8} className={`${field} num`} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            <Button type="button" variant="outline" icon="refresh" onClick={() => setPassword(makePassword())}>{t("cGenerate")}</Button>
          </span></label>
        <div className="sm:col-span-2"><Button type="submit" icon="check" loading={busy}>{t("cCreate")}</Button></div>
      </form>
    </Card>);
}

function Logins({ company, onClose }: { company: Company; onClose: () => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [users, setUsers] = useState<User[] | null>(null);
  const [username, setUsername] = useState(""), [password, setPassword] = useState(makePassword()), [role, setRole] = useState<Role>("viewer");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setUsers((await call(`/api/admin/companies/${company.id}/users`)).users); } catch (e) { toast("error", (e as Error).message); }
  }, [company.id, toast]);
  useEffect(() => { load(); }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await call(`/api/admin/companies/${company.id}/users`, "POST", { username, password, role });
      toast("success", t("uSaved"), `${username} · ${password}`);
      setUsername(""); setPassword(makePassword()); load();
    } catch (err) { toast("error", (err as Error).message); }
    setBusy(false);
  };
  const patch = async (u: User, body: Record<string, unknown>, done: string) => {
    try { await call(`/api/admin/users/${u.id}`, "PATCH", body); toast("success", done); load(); }
    catch (e) { toast("error", (e as Error).message); }
  };
  const removeUser = async (u: User) => {
    if (!window.confirm(t("uDeleteQ").replace("{user}", u.username))) return;
    try { await call(`/api/admin/users/${u.id}`, "DELETE"); toast("success", t("uDeleted"), u.username); load(); }
    catch (e) { toast("error", (e as Error).message); }
  };
  const reset = (u: User) => {
    const p = window.prompt(t("uResetQ").replace("{user}", u.username), makePassword());
    if (p) patch(u, { password: p }, `${t("uResetDone")}: ${u.username} · ${p}`);
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader title={t("uTitle").replace("{name}", company.name)} icon="users" count={users?.length || undefined}
        actions={<Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label={t("close")} />} />
      {users === null ? <div className="px-5 pb-5"><Skeleton className="h-10" /></div> : (
        <TableWrap minWidth={640} maxHeight="max-h-[50vh]">
          <table className="data-table">
            <thead><tr><th>{t("aUser")}</th><th>{t("aRole")}</th><th>{t("cStatus")}</th><th>{t("uLastLogin")}</th><th className="r" /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="font-medium">{u.username}</td>
                  <td>
                    <select value={u.role} onChange={(e) => patch(u, { role: e.target.value }, t("uSaved"))} className="field h-8 py-0 text-sm" aria-label={t("aRole")}>
                      {(["owner", "admin", "viewer"] as const).map((r) => <option key={r} value={r}>{t(ROLE_KEY[r])}</option>)}
                    </select></td>
                  <td className={u.disabled ? "text-bad" : "text-good"}>{u.disabled ? t("uOff") : t("cActive")}</td>
                  <td className="text-muted">{u.last_login ? ago(u.last_login, Date.now()) : t("cNever")}</td>
                  <td className="r whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => reset(u)}>{t("uReset")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => patch(u, { disabled: !u.disabled }, t("uSaved"))}>{u.disabled ? t("uEnable") : t("uDisable")}</Button>
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => removeUser(u)} aria-label={`${t("uDelete")} ${u.username}`} className="text-bad" />
                  </td>
                </tr>))}
            </tbody>
          </table>
        </TableWrap>)}
      <form onSubmit={add} className="grid gap-3 border-t border-line p-5 sm:grid-cols-[1fr_1fr_auto_auto]">
        <input value={username} onChange={(e) => setUsername(e.target.value)} required pattern="[A-Za-z0-9._@\-]{3,40}" placeholder={t("aUser")} aria-label={t("aUser")} className="field" autoComplete="off" />
        <input value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} placeholder={t("cPassword")} aria-label={t("cPassword")} className="field num" autoComplete="new-password" />
        <select value={role} onChange={(e) => setRole(e.target.value as Role)} className="field" aria-label={t("aRole")}>
          {(["owner", "admin", "viewer"] as const).map((r) => <option key={r} value={r}>{t(ROLE_KEY[r])}</option>)}
        </select>
        <Button type="submit" icon="check" loading={busy}>{t("uAdd")}</Button>
      </form>
    </Card>);
}
