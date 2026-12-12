"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase, GATEWAY_DEVICE } from "@/lib/supabase";
import { ago } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import { useNotifications } from "@/lib/notifications";
import { ROLE_KEY, useMe } from "@/lib/me";
import type { UiKey } from "@/lib/i18n";
import Icon, { type IconName } from "@/components/ui/Icon";
import { StatusDot } from "@/components/ui/Badge";

// data: shows camera data (hidden until the company's cameras are connected); superadmin: only for the super-admin
type NavLink = { href: string; label: UiKey; hint: UiKey; icon: IconName; data?: boolean; superadmin?: boolean };
const groups: { title: UiKey; links: NavLink[] }[] = [
  { title: "navMonitor", links: [
    { href: "/", label: "dashboard", hint: "dashboardHint", icon: "spark", data: true },
    { href: "/live", label: "liveAnalysis", hint: "liveAnalysisHint", icon: "activity", data: true },
    { href: "/cameras", label: "cameras", hint: "camerasHint", icon: "grid", data: true },
    { href: "/notifications", label: "notifications", hint: "notificationsHint", icon: "bell", data: true },
    { href: "/table", label: "lunch", hint: "lunchHint", icon: "utensils", data: true },
    { href: "/visits", label: "visits", hint: "visitsHint", icon: "door", data: true },
  ] },
  { title: "navManage", links: [
    { href: "/staff", label: "staff", hint: "staffHint", icon: "userCheck", data: true },
    { href: "/account", label: "account", hint: "accountHint", icon: "user" },
  ] },
];
const allLinks = groups.flatMap((g) => g.links);

/** The site's analysis system (gateway on the customer PC): online when it sent a heartbeat in the last 90 s. */
function useSystemStatus() {
  const [last, setLast] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from("devices").select("last_seen").eq("id", GATEWAY_DEVICE).maybeSingle();
      const ls = (data as { last_seen: string | null } | null)?.last_seen;
      setLast(ls ? new Date(ls).getTime() : 0);
    };
    load();
    const r = setInterval(load, 20e3), t = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(r); clearInterval(t); };
  }, []);
  return { last, now, online: last !== null && last > 0 && now - last < 90e3 };
}

function SystemCard() {
  const { t } = usePrefs();
  const { last, now, online } = useSystemStatus();
  return (
    <div className="flex items-center gap-2.5 rounded-xl border border-line bg-subtle/60 p-3">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-panel text-muted ring-1 ring-line"><Icon name="cpu" size={15} /></span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{t("system")}</p>
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <StatusDot tone={last === null ? "neutral" : online ? "good" : "bad"} pulse={online} />
          {last === null ? t("checking") : online ? t("online") : `${t("offline")} · ${ago(last ? new Date(last).toISOString() : null, now)}`}
        </p>
      </div>
    </div>
  );
}

/** Theme and language switches (apply to the whole website). */
function PrefSwitches() {
  const { t, theme, setTheme, lang, setLang } = usePrefs();
  const btn = "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[12px] font-medium transition-colors";
  const on = "bg-panel text-fg shadow-sm ring-1 ring-line", off = "text-muted hover:text-fg";
  return (
    <div className="space-y-2">
      <div role="group" aria-label={t("theme")} className="flex gap-0.5 rounded-[10px] border border-line bg-subtle p-0.5">
        <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")} className={`${btn} ${theme === "light" ? on : off}`}>
          <Icon name="sun" size={13} />{t("light")}</button>
        <button type="button" aria-pressed={theme === "dark"} onClick={() => setTheme("dark")} className={`${btn} ${theme === "dark" ? on : off}`}>
          <Icon name="moon" size={13} />{t("dark")}</button>
      </div>
      <div role="group" aria-label={t("language")} className="flex gap-0.5 rounded-[10px] border border-line bg-subtle p-0.5">
        <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")} className={`${btn} ${lang === "en" ? on : off}`}>
          <Icon name="globe" size={13} />English</button>
        <button type="button" aria-pressed={lang === "gu"} onClick={() => setLang("gu")} className={`${btn} ${lang === "gu" ? on : off}`}>ગુજરાતી</button>
      </div>
    </div>
  );
}

function LogoutButton({ to = "/login" }: { to?: string }) {
  const { t } = usePrefs();
  const [busy, setBusy] = useState(false);
  const out = async () => {
    setBusy(true);
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location.href = to;
  };
  return (
    <button type="button" onClick={out} disabled={busy}
      className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-subtle hover:text-fg disabled:opacity-50">
      <Icon name="logout" size={17} className="text-faint" />{busy ? t("signingOut") : t("logout")}
    </button>
  );
}

function Brand() {
  const { t } = usePrefs();
  return (
    <Link href="/" className="flex items-center gap-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/netraiq-mark.png" alt="NetraIQ" className="h-9 w-auto shrink-0" />
      <span className="leading-tight">
        <span className="block text-[15px] font-semibold tracking-tight">NetraIQ</span>
        <span className="block text-[11px] text-muted">{t("brandSub")}</span>
      </span>
    </Link>
  );
}

function Links({ path, onPick }: { path: string; onPick?: () => void }) {
  const { t } = usePrefs();
  const { unread } = useNotifications();
  const me = useMe();
  const show = (l: NavLink) => (!l.superadmin || me?.role === "superadmin") && (!l.data || !me || me.connected);
  return (
    <nav className="space-y-5" aria-label="Main">
      {groups.filter((g) => g.links.some(show)).map((g) => (
        <div key={g.title}>
          <p className="px-3 pb-2 text-[11px] font-medium tracking-wider text-faint uppercase">{t(g.title)}</p>
          <div className="space-y-0.5">
            {g.links.filter(show).map((l) => {
              const on = path === l.href;
              return (
                <Link key={l.href} href={l.href} onClick={onPick} aria-current={on ? "page" : undefined} title={t(l.hint)}
                  className={`group flex items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-colors duration-150 ${
                    on ? "bg-accent/10 text-accent" : "text-muted hover:bg-subtle hover:text-fg"}`}>
                  <Icon name={l.icon} size={17} className={on ? "text-accent" : "text-faint group-hover:text-muted"} />
                  <span className="flex-1">{t(l.label)}</span>
                  {l.href === "/notifications" && unread > 0 && (
                    <span className="num min-w-5 rounded-full bg-bad px-1.5 py-0.5 text-center text-[11px] font-semibold text-white" aria-label={`${unread} ${t("nNew")}`}>
                      {unread > 99 ? "99+" : unread}</span>)}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

/** Who is signed in, and for which company. */
function UserCard() {
  const { t } = usePrefs();
  const me = useMe();
  if (!me) return null;
  return (
    <Link href="/account" className="flex items-center gap-2.5 rounded-xl border border-line p-3 transition-colors hover:bg-subtle">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent/10 text-[13px] font-semibold uppercase text-accent">{me.username.slice(0, 1)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{me.username}</span>
        <span className="block truncate text-xs text-muted">{me.company?.name ?? t(ROLE_KEY[me.role])}{me.company ? ` · ${t(ROLE_KEY[me.role])}` : ""}</span>
      </span>
    </Link>
  );
}

function Footer() {
  const me = useMe();
  return <div className="space-y-2 border-t border-line p-3"><PrefSwitches /><UserCard />{(!me || me.connected) && <SystemCard />}<LogoutButton /></div>;
}

export default function Nav() {
  const { t } = usePrefs();
  const path = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const page = allLinks.find((l) => l.href === path);
  if (path === "/login" || path === "/admin/login") return null;
  if (path === "/admin" || path.startsWith("/admin/")) return <AdminNav path={path} />;

  return (
    <>
      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-panel lg:flex">
        <div className="px-5 pt-5 pb-6"><Brand /></div>
        <div className="flex-1 overflow-y-auto px-3"><Links path={path} /></div>
        <Footer />
      </aside>

      {/* mobile / tablet top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-panel/90 px-4 backdrop-blur lg:hidden">
        <button type="button" onClick={() => setOpen(true)} aria-label={t("openMenu")}
          className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg">
          <Icon name="menu" size={20} />
        </button>
        <Brand />
        {page && <span className="ml-auto truncate text-sm text-muted">{t(page.label)}</span>}
      </header>

      {/* mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
          <div className="toast-in absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-panel shadow-lg">
            <div className="flex items-center justify-between px-5 pt-4 pb-5">
              <Brand />
              <button type="button" onClick={() => setOpen(false)} aria-label={t("closeMenu")}
                className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg">
                <Icon name="x" size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-3"><Links path={path} onPick={() => setOpen(false)} /></div>
            <Footer />
          </div>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ the Admin portal (/admin): its own menu
const adminLinks: NavLink[] = [
  { href: "/admin", label: "overview", hint: "overviewHint", icon: "chart" },
  { href: "/admin/companies", label: "companies", hint: "companiesHint", icon: "layers" },
];

function AdminNav({ path }: { path: string }) {
  const { t } = usePrefs();
  const me = useMe();
  const links = (
    <nav className="space-y-0.5" aria-label="Admin">
      {adminLinks.map((l) => {
        const on = path === l.href;
        return (
          <Link key={l.href} href={l.href} aria-current={on ? "page" : undefined} title={t(l.hint)}
            className={`flex items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-colors ${
              on ? "bg-accent/10 text-accent" : "text-muted hover:bg-subtle hover:text-fg"}`}>
            <Icon name={l.icon} size={17} className={on ? "text-accent" : "text-faint"} />{t(l.label)}
          </Link>);
      })}
    </nav>);
  const who = me && (
    <div className="flex items-center gap-2.5 rounded-xl border border-line p-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent/10 text-accent"><Icon name="shield" size={15} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{me.username}</span>
        <span className="block truncate text-xs text-muted">{t("roleSuperadmin")}</span>
      </span>
    </div>);
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-panel lg:flex">
        <div className="px-5 pt-5 pb-6">
          <Link href="/admin" className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/netraiq-mark.png" alt="NetraIQ" className="h-9 w-auto shrink-0" />
            <span className="leading-tight">
              <span className="block text-[15px] font-semibold tracking-tight">NetraIQ</span>
              <span className="block text-[11px] text-muted">{t("adminPortal")}</span>
            </span>
          </Link>
        </div>
        <div className="flex-1 overflow-y-auto px-3">{links}</div>
        <div className="space-y-2 border-t border-line p-3"><PrefSwitches />{who}<LogoutButton to="/admin/login" /></div>
      </aside>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-panel/90 px-4 backdrop-blur lg:hidden">
        <span className="text-[15px] font-semibold">{t("adminPortal")}</span>
        <span className="ml-auto flex gap-1">
          {adminLinks.map((l) => (
            <Link key={l.href} href={l.href} className={`rounded-lg px-2.5 py-1.5 text-sm ${path === l.href ? "bg-accent/10 text-accent" : "text-muted"}`}>{t(l.label)}</Link>))}
          <button type="button" aria-label={t("logout")} title={t("logout")} className="grid w-9 place-items-center rounded-lg text-muted hover:text-fg"
            onClick={async () => { await fetch("/api/logout", { method: "POST" }).catch(() => {}); window.location.href = "/admin/login"; }}>
            <Icon name="logout" size={17} /></button>
        </span>
      </header>
    </>
  );
}
