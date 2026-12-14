"use client";
import { useCallback, useEffect, useState } from "react";
import PageHeader from "@/components/ui/PageHeader";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";
import { Card, CardHeader, TableWrap } from "@/components/ui/Card";
import { EmptyState, Skeleton } from "@/components/ui/Feedback";
import { useToast } from "@/components/ui/Toast";
import { usePrefs } from "@/lib/prefs";
import { ROLE_KEY, useMe, type Role } from "@/lib/me";
import { ago } from "@/lib/format";
import { call, type Company, type MailResult } from "@/lib/admin";

type User = { id: string; username: string; role: Role; disabled: boolean; last_login: string | null; created_at: string;
  email: string | null; must_change_password: boolean };
type Made = { title: string; username: string; password: string; email: string | null; mail: MailResult };

/** 12 readable characters (no 0/O, 1/l), from the browser's secure random generator. */
function makePassword() {
  const a = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => a[n % a.length]).join("");
}
const EMAIL_RE = "[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}", PHONE_RE = "\\+?[0-9][0-9 \\-]{6,18}";
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31);

export default function CompaniesPage() {
  const { t, lang } = usePrefs();
  const me = useMe();
  const toast = useToast();
  const [list, setList] = useState<Company[] | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [open, setOpen] = useState<Company | null>(null);
  const [editing, setEditing] = useState<Company | null>(null);
  const [made, setMade] = useState<Made | null>(null);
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

      {made && <Handover made={made} onClose={() => setMade(null)} />}
      {showNew && <NewCompany onCreated={(m) => { setShowNew(false); setMade(m); load(); }} />}
      {editing && <EditCompany company={editing} onClose={(saved) => { setEditing(null); if (saved) load(); }} />}

      <Card className="overflow-hidden">
        <CardHeader title={t("companies")} icon="layers" count={list?.length || undefined} />
        {list === null ? <div className="space-y-2 px-5 pb-5">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : list.length === 0 ? <EmptyState icon="layers" title={t("cNone")} />
          : (
            <TableWrap minWidth={1120} maxHeight="max-h-[60vh]">
              <table className="data-table">
                <thead><tr>
                  <th>{t("cName")}</th><th>{t("cContact")}</th><th>{t("cStatus")}</th><th className="r">{t("cUsers")}</th><th className="r">{t("cCameras")}</th>
                  <th className="r">{t("cPcs")}</th><th>{t("cLastData")}</th><th>{t("cCreatedAt")}</th><th className="r" /></tr></thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id}>
                      <td><span className="font-medium">{c.name}</span><span className="block text-xs text-muted">{c.slug}{c.location ? ` · ${c.location}` : ""}</span></td>
                      <td className="text-xs">{c.email || c.phone ? <>{c.email && <span className="block">{c.email}</span>}{c.phone && <span className="block text-muted num">{c.phone}</span>}</> : <span className="text-muted">—</span>}</td>
                      <td><span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${c.status === "active"
                        ? "bg-good/10 text-good ring-good/25" : "bg-bad/10 text-bad ring-bad/25"}`}>{c.status === "active" ? t("cActive") : t("cSuspended")}</span></td>
                      <td className="r num">{c.users}</td>
                      <td className="r num">{c.cameras}{c.cameras ? <span className="block text-xs text-muted">{c.cameras_live} {t("cLive")}</span> : null}</td>
                      <td className="r num">{c.pcs}{c.pcs ? <span className="block text-xs text-muted">{c.pcs_online} {t("online")}</span> : null}</td>
                      <td className="text-muted">{c.last_seen ? ago(c.last_seen, Date.now()) : t("cNever")}</td>
                      <td className="text-muted">{date(c.created_at)}</td>
                      <td className="r whitespace-nowrap">
                        <Button size="sm" variant="ghost" icon="users" onClick={() => setOpen(c)}>{t("cUsers")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setEditing(c); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{t("cEdit")}</Button>
                        {c.slug !== "work24" && <Button size="sm" variant="ghost" onClick={() => setStatus(c)}>{c.status === "active" ? t("cSuspend") : t("cActivate")}</Button>}
                        {c.slug !== "work24" && <Button size="sm" variant="ghost" icon="trash" onClick={() => remove(c)} aria-label={`${t("cDelete")} ${c.name}`} className="text-bad" />}
                      </td>
                    </tr>))}
                </tbody>
              </table>
            </TableWrap>)}
      </Card>

      {open && <Logins company={open} onMade={setMade} onClose={() => { setOpen(null); load(); }} />}
      {open && <Pcs company={open} />}
    </div>
  );
}

/** After creating a login or resetting a password: was it e-mailed? If not, the details to hand over (shown once). */
function Handover({ made, onClose }: { made: Made; onClose: () => void }) {
  const { t } = usePrefs();
  const sent = made.mail?.sent === true;
  const why = !made.email ? t("mNoEmail") : made.mail && !made.mail.sent && made.mail.reason === "not_configured" ? t("mNotSetUp") : t("mFailed");
  return (
    <Card>
      <CardHeader title={made.title} icon="checkCircle" actions={<Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label={t("close")} />} />
      <div className="space-y-3 px-5 pb-5 text-sm">
        {sent ? <p className="flex items-start gap-2 text-good"><Icon name="checkCircle" size={16} className="mt-0.5 shrink-0" />{t("mSent").replace("{email}", made.email ?? "")}</p>
          : <p className="flex items-start gap-2 text-warn"><Icon name="info" size={16} className="mt-0.5 shrink-0" />{why} {t("cHandOver")}</p>}
        {!sent && (
          <div className="rounded-xl bg-subtle p-4 font-mono text-[13px]">
            <p>{t("aUser")}: <b>{made.username}</b></p><p>{t("cTempPassword")}: <b>{made.password}</b></p>
          </div>)}
        <p className="text-xs text-muted">{t("mFirstLogin")}</p>
        <Button icon="check" onClick={onClose}>{t("close")}</Button>
      </div>
    </Card>);
}

function NewCompany({ onCreated }: { onCreated: (m: Made) => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [name, setName] = useState(""), [slug, setSlug] = useState(""), [slugEdited, setSlugEdited] = useState(false);
  const [email, setEmail] = useState(""), [phone, setPhone] = useState(""), [location, setLocation] = useState("");
  const [username, setUsername] = useState(""), [password, setPassword] = useState(makePassword());
  const [busy, setBusy] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await call("/api/admin/companies", "POST", { name, slug, email, phone, location, username, password });
      toast("success", t("cCreated"), name);
      onCreated({ title: `${t("cCreated")}: ${name}`, username, password, email, mail: r.mail ?? null });
    } catch (err) { toast("error", (err as Error).message); }
    setBusy(false);
  };

  const field = "field w-full", label = "space-y-1.5 text-sm font-medium";
  return (
    <Card>
      <CardHeader title={t("cNew")} icon="layers" />
      <form onSubmit={create} className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
        <label className={label}>{t("cName")}
          <input value={name} required maxLength={80} className={field} autoComplete="off"
            onChange={(e) => { setName(e.target.value); if (!slugEdited) setSlug(slugify(e.target.value)); }} /></label>
        <label className={label}>{t("cSlug")} <span className="font-normal text-muted">({t("cSlugHint")})</span>
          <input value={slug} required pattern="[a-z0-9][a-z0-9-]{1,30}" className={`${field} num`} autoComplete="off"
            onChange={(e) => { setSlug(e.target.value.toLowerCase()); setSlugEdited(true); }} /></label>
        <label className={label}>{t("cEmail")} <span className="font-normal text-muted">({t("cEmailHint")})</span>
          <input type="email" value={email} required maxLength={120} pattern={EMAIL_RE} className={field} autoComplete="off" onChange={(e) => setEmail(e.target.value)} /></label>
        <label className={label}>{t("cPhone")}
          <input type="tel" value={phone} required maxLength={20} pattern={PHONE_RE} placeholder="+91 98765 43210" className={`${field} num`} autoComplete="off" onChange={(e) => setPhone(e.target.value)} /></label>
        <label className={`${label} sm:col-span-2`}>{t("cLocation")}
          <input value={location} required maxLength={120} placeholder={t("cLocationHint")} className={field} autoComplete="off" onChange={(e) => setLocation(e.target.value)} /></label>
        <label className={label}>{t("cOwner")}
          <input value={username} required pattern="[A-Za-z0-9._@\-]{3,40}" className={field} autoComplete="off"
            onChange={(e) => setUsername(e.target.value)} /></label>
        <label className={label}>{t("cTempPassword")}
          <span className="flex gap-2">
            <input value={password} required minLength={8} className={`${field} num`} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            <Button type="button" variant="outline" icon="refresh" onClick={() => setPassword(makePassword())}>{t("cGenerate")}</Button>
          </span></label>
        <p className="text-xs text-muted sm:col-span-2">{t("cMailNote")}</p>
        <div className="sm:col-span-2"><Button type="submit" icon="check" loading={busy}>{t("cCreate")}</Button></div>
      </form>
    </Card>);
}

function EditCompany({ company, onClose }: { company: Company; onClose: (saved: boolean) => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [name, setName] = useState(company.name), [email, setEmail] = useState(company.email ?? "");
  const [phone, setPhone] = useState(company.phone ?? ""), [location, setLocation] = useState(company.location ?? "");
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await call(`/api/admin/companies/${company.id}`, "PATCH", { name, email, phone, location }); toast("success", t("uSaved"), name); onClose(true); }
    catch (err) { toast("error", (err as Error).message); }
    setBusy(false);
  };
  const field = "field w-full", label = "space-y-1.5 text-sm font-medium";
  return (
    <Card>
      <CardHeader title={`${t("cEdit")}: ${company.name}`} icon="layers" actions={<Button size="sm" variant="ghost" icon="x" onClick={() => onClose(false)} aria-label={t("close")} />} />
      <form onSubmit={save} className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
        <label className={label}>{t("cName")}<input value={name} required maxLength={80} className={field} onChange={(e) => setName(e.target.value)} /></label>
        <label className={label}>{t("cEmail")}<input type="email" value={email} required maxLength={120} pattern={EMAIL_RE} className={field} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className={label}>{t("cPhone")}<input type="tel" value={phone} required maxLength={20} pattern={PHONE_RE} className={`${field} num`} onChange={(e) => setPhone(e.target.value)} /></label>
        <label className={label}>{t("cLocation")}<input value={location} required maxLength={120} className={field} onChange={(e) => setLocation(e.target.value)} /></label>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" icon="check" loading={busy}>{t("cSave")}</Button>
          <Button type="button" variant="ghost" onClick={() => onClose(false)}>{t("close")}</Button>
        </div>
      </form>
    </Card>);
}

type Pc = { id: string; name: string; created_at: string; last_seen: string | null; revoked_at: string | null; cameras: number };

/** Office PCs of a company: each has a PC token (shown once). The PC signs in with it and everything it sends is
 *  filed under this company. */
function Pcs({ company }: { company: Company }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [pcs, setPcs] = useState<Pc[] | null>(null);
  const [name, setName] = useState(""), [busy, setBusy] = useState(false);
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const load = useCallback(async () => {
    try { setPcs((await call(`/api/admin/companies/${company.id}/pcs`)).pcs); } catch (e) { toast("error", (e as Error).message); }
  }, [company.id, toast]);
  useEffect(() => { setToken(null); load(); }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await call(`/api/admin/companies/${company.id}/pcs`, "POST", { name });
      setToken({ name: name || "Office PC", token: r.token }); setName(""); load();
    } catch (err) { toast("error", (err as Error).message); }
    setBusy(false);
  };
  const revoke = async (p: Pc) => {
    if (!window.confirm(t("pcRevokeQ").replace("{name}", p.name))) return;
    try { await call(`/api/admin/pcs/${p.id}`, "DELETE"); toast("success", t("pcRevoked"), p.name); load(); }
    catch (e) { toast("error", (e as Error).message); }
  };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const snippet = token ? `api_url: ${origin}\npc_token: ${token.token}` : "";

  return (
    <Card className="overflow-hidden">
      <CardHeader title={t("pcTitle").replace("{name}", company.name)} icon="camera" count={pcs?.filter((p) => !p.revoked_at).length || undefined} />
      {token && (
        <div className="space-y-2 border-b border-line px-5 pb-4 text-sm">
          <p className="flex items-start gap-2 text-warn"><Icon name="info" size={16} className="mt-0.5 shrink-0" />{t("pcTokenOnce")}</p>
          <pre className="select-all overflow-x-auto rounded-xl bg-subtle p-3 font-mono text-[12px]">{snippet}</pre>
          <Button size="sm" variant="outline" icon="check" onClick={() => { navigator.clipboard?.writeText(snippet); toast("success", t("pcCopied")); }}>{t("pcCopy")}</Button>
        </div>)}
      {pcs === null ? <div className="px-5 pb-5"><Skeleton className="h-10" /></div> : pcs.length === 0 ? <p className="px-5 pb-4 text-sm text-muted">{t("pcNone")}</p> : (
        <TableWrap minWidth={640} maxHeight="max-h-[40vh]">
          <table className="data-table">
            <thead><tr><th>{t("cName")}</th><th className="r">{t("cCameras")}</th><th>{t("cLastData")}</th><th>{t("cStatus")}</th><th className="r" /></tr></thead>
            <tbody>
              {pcs.map((p) => (
                <tr key={p.id}>
                  <td className="font-medium">{p.name}</td>
                  <td className="r num">{p.cameras}</td>
                  <td className="text-muted">{p.last_seen ? ago(p.last_seen, Date.now()) : t("cNever")}</td>
                  <td className={p.revoked_at ? "text-bad" : "text-good"}>{p.revoked_at ? t("pcRevokedTag") : t("cActive")}</td>
                  <td className="r">{!p.revoked_at && <Button size="sm" variant="ghost" icon="trash" onClick={() => revoke(p)} aria-label={`${t("pcRevoke")} ${p.name}`} className="text-bad" />}</td>
                </tr>))}
            </tbody>
          </table>
        </TableWrap>)}
      <form onSubmit={add} className="grid gap-3 border-t border-line p-5 sm:grid-cols-[1fr_auto]">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={t("pcNamePh")} aria-label={t("cName")} className="field" autoComplete="off" />
        <Button type="submit" icon="check" loading={busy}>{t("pcAdd")}</Button>
      </form>
    </Card>);
}

function Logins({ company, onClose, onMade }: { company: Company; onClose: () => void; onMade: (m: Made) => void }) {
  const { t } = usePrefs();
  const toast = useToast();
  const [users, setUsers] = useState<User[] | null>(null);
  const [username, setUsername] = useState(""), [password, setPassword] = useState(makePassword()), [role, setRole] = useState<Role>("viewer");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setUsers((await call(`/api/admin/companies/${company.id}/users`)).users); } catch (e) { toast("error", (e as Error).message); }
  }, [company.id, toast]);
  useEffect(() => { load(); }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await call(`/api/admin/companies/${company.id}/users`, "POST", { username, password, role, email });
      toast("success", t("uSaved"), username);
      onMade({ title: `${t("uAdd")}: ${username}`, username, password, email: email || null, mail: r.mail ?? null });
      setUsername(""); setEmail(""); setPassword(makePassword()); load();
      window.scrollTo({ top: 0, behavior: "smooth" });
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
  const reset = async (u: User) => {
    const p = window.prompt(t("uResetQ").replace("{user}", u.username), makePassword());
    if (!p) return;
    try {
      const r = await call(`/api/admin/users/${u.id}`, "PATCH", { password: p });
      toast("success", t("uResetDone"), u.username);
      onMade({ title: `${t("uResetDone")}: ${u.username}`, username: u.username, password: p, email: u.email, mail: r.mail ?? null });
      load(); window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) { toast("error", (e as Error).message); }
  };
  const setEmailOf = (u: User) => {
    const e = window.prompt(t("uEmailQ").replace("{user}", u.username), u.email ?? "");
    if (e !== null && e.trim() !== (u.email ?? "")) patch(u, { email: e.trim() }, t("uSaved"));
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader title={t("uTitle").replace("{name}", company.name)} icon="users" count={users?.length || undefined}
        actions={<Button size="sm" variant="ghost" icon="x" onClick={onClose} aria-label={t("close")} />} />
      {users === null ? <div className="px-5 pb-5"><Skeleton className="h-10" /></div> : (
        <TableWrap minWidth={820} maxHeight="max-h-[50vh]">
          <table className="data-table">
            <thead><tr><th>{t("aUser")}</th><th>{t("cEmail")}</th><th>{t("aRole")}</th><th>{t("cStatus")}</th><th>{t("uLastLogin")}</th><th className="r" /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="font-medium">{u.username}{u.must_change_password && <span className="block text-xs font-normal text-warn">{t("uMustChange")}</span>}</td>
                  <td className="text-xs"><button type="button" onClick={() => setEmailOf(u)} className="text-left hover:underline">{u.email || <span className="text-muted">{t("uAddEmail")}</span>}</button></td>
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
      <form onSubmit={add} className="grid gap-3 border-t border-line p-5 sm:grid-cols-[1fr_1fr_1fr_auto_auto]">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} placeholder={`${t("cEmail")} (${t("optional")})`} aria-label={t("cEmail")} className="field" autoComplete="off" />
        <input value={username} onChange={(e) => setUsername(e.target.value)} required pattern="[A-Za-z0-9._@\-]{3,40}" placeholder={t("aUser")} aria-label={t("aUser")} className="field" autoComplete="off" />
        <input value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} placeholder={t("cPassword")} aria-label={t("cPassword")} className="field num" autoComplete="new-password" />
        <select value={role} onChange={(e) => setRole(e.target.value as Role)} className="field" aria-label={t("aRole")}>
          {(["owner", "admin", "viewer"] as const).map((r) => <option key={r} value={r}>{t(ROLE_KEY[r])}</option>)}
        </select>
        <Button type="submit" icon="check" loading={busy}>{t("uAdd")}</Button>
      </form>
    </Card>);
}
