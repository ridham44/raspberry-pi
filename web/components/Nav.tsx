"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase, DEVICE, CAMERAS, setCamera } from "@/lib/supabase";
import { ago } from "@/lib/format";
import Icon, { type IconName } from "@/components/ui/Icon";
import { StatusDot } from "@/components/ui/Badge";

const links: { href: string; label: string; icon: IconName; hint: string }[] = [
  { href: "/cameras", label: "All cameras", icon: "grid", hint: "Every camera side by side" },
  { href: "/", label: "Live", icon: "activity", hint: "People, objects and activity" },
  { href: "/live-pi", label: "Live Pi", icon: "cpu", hint: "AI output from the Raspberry Pi" },
  { href: "/live-pc", label: "Live PC", icon: "cpu", hint: "AI output from the office PC" },
  { href: "/reports", label: "AI reports", icon: "file", hint: "Team behaviour reports written by AI" },
  { href: "/table", label: "Table", icon: "utensils", hint: "Smart table monitoring" },
  { href: "/heatmap", label: "Heatmap", icon: "flame", hint: "Where people spend time" },
  { href: "/visits", label: "Visits", icon: "door", hint: "Every visit, by day" },
  { href: "/history", label: "History", icon: "chart", hint: "Trends over time" },
];

/** Device status for the sidebar: online when the Pi sent anything in the last 45 s. */
function useDeviceStatus() {
  const [s, setS] = useState<{ name: string; last: number; temp: number | null; fps: number | null } | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const load = async () => {
      const [d, c] = await Promise.all([
        supabase.from("devices").select("name,last_seen,cpu_temp,fps").eq("id", DEVICE).maybeSingle(),
        supabase.from("live_cabin").select("updated_at").eq("device_id", DEVICE).maybeSingle(),
      ]);
      const dv = d.data as { name: string; last_seen: string | null; cpu_temp: number | null; fps: number | null } | null;
      const cu = (c.data as { updated_at: string } | null)?.updated_at;
      setS({
        name: dv?.name ?? DEVICE,
        last: Math.max(dv?.last_seen ? new Date(dv.last_seen).getTime() : 0, cu ? new Date(cu).getTime() : 0),
        temp: dv?.cpu_temp ?? null, fps: dv?.fps ?? null,
      });
    };
    load();
    const r = setInterval(load, 20e3), t = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(r); clearInterval(t); };
  }, []);
  const online = !!s && s.last > 0 && now - s.last < 45e3;
  return { s, online, now };
}

function DeviceCard() {
  const { s, online, now } = useDeviceStatus();
  return (
    <div className="rounded-xl border border-line bg-subtle/60 p-3">
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel text-muted ring-1 ring-line"><Icon name="cpu" size={14} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{s?.name ?? "Loading…"}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <StatusDot tone={!s ? "neutral" : online ? "good" : "bad"} pulse={online} />
            {!s ? "checking…" : online ? "Online" : `Offline · ${ago(s.last ? new Date(s.last).toISOString() : null, now)}`}
          </p>
        </div>
      </div>
      {online && (s?.fps != null || s?.temp != null) && (
        <div className="mt-2.5 flex gap-3 border-t border-line pt-2.5 text-xs text-muted">
          {s?.fps != null && <span className="num flex items-center gap-1"><Icon name="gauge" size={12} />{s.fps} fps</span>}
          {s?.temp != null && <span className={`num flex items-center gap-1 ${s.temp >= 80 ? "text-bad" : ""}`}><Icon name="thermo" size={12} />{s.temp} °C</span>}
        </div>
      )}
    </div>
  );
}

/** Camera picker: every page (Live, Visits, History...) shows the selected camera. Rendered after mount. */
function CameraSwitch() {
  const [cur, setCur] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setCur(DEVICE);
    const load = async () => {
      const { data } = await supabase.from("devices").select("id,last_seen").in("id", CAMERAS.map((c) => c.id));
      const m: Record<string, boolean> = {};
      for (const d of (data ?? []) as { id: string; last_seen: string | null }[])
        m[d.id] = !!d.last_seen && Date.now() - new Date(d.last_seen).getTime() < 90e3;
      setLive(m);
    };
    load();
    const t = setInterval(load, 30e3);
    return () => clearInterval(t);
  }, []);
  const on = cur ? live[cur] : undefined;
  return (
    <div className="px-3 pb-4">
      <label htmlFor="cam-pick" className="block pb-2 text-[11px] font-medium tracking-wider text-faint uppercase">Camera</label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">
          <StatusDot tone={on === undefined ? "neutral" : on ? "good" : "bad"} pulse={!!on} />
        </span>
        <select id="cam-pick" value={cur ?? ""} onChange={(e) => setCamera(e.target.value)}
          className="h-9 w-full appearance-none rounded-[10px] border border-line bg-subtle/60 pl-7 pr-8 text-sm font-medium outline-none focus:border-accent">
          {cur === null && <option value="">Loading…</option>}
          {CAMERAS.map((c) => (
            <option key={c.id} value={c.id}>{c.name}{live[c.id] ? " · AI on" : ""}</option>
          ))}
        </select>
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-faint">▾</span>
      </div>
    </div>
  );
}

function LogoutButton() {
  const [busy, setBusy] = useState(false);
  const out = async () => {
    setBusy(true);
    await fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location.href = "/login";
  };
  return (
    <button type="button" onClick={out} disabled={busy}
      className="mt-2 flex w-full items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-subtle hover:text-fg disabled:opacity-50">
      <Icon name="logout" size={17} className="text-faint" />{busy ? "Signing out…" : "Log out"}
    </button>
  );
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/netraiq-mark.png" alt="NetraIQ logo" className="h-9 w-auto shrink-0" />
      <span className="leading-tight">
        <span className="block text-[15px] font-semibold tracking-tight">NetraIQ</span>
        <span className="block text-[11px] text-muted">AI video analytics</span>
      </span>
    </Link>
  );
}

function Links({ path, onPick }: { path: string; onPick?: () => void }) {
  return (
    <nav className="space-y-0.5" aria-label="Main">
      {links.map((l) => {
        const on = path === l.href;
        return (
          <Link key={l.href} href={l.href} onClick={onPick} aria-current={on ? "page" : undefined}
            className={`group flex items-center gap-3 rounded-[10px] px-3 py-2 text-sm font-medium transition-colors duration-150 ${
              on ? "bg-accent/10 text-accent" : "text-muted hover:bg-subtle hover:text-fg"}`}>
            <Icon name={l.icon} size={17} className={on ? "text-accent" : "text-faint group-hover:text-muted"} />
            <span className="flex-1">{l.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export default function Nav() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  const page = links.find((l) => l.href === path);
  if (path === "/login") return null;

  return (
    <>
      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-line bg-panel lg:flex">
        <div className="px-5 pt-5 pb-6"><Brand /></div>
        <CameraSwitch />
        <div className="flex-1 overflow-y-auto px-3">
          <p className="px-3 pb-2 text-[11px] font-medium tracking-wider text-faint uppercase">Monitor</p>
          <Links path={path} />
        </div>
        <div className="p-3"><DeviceCard /><LogoutButton /></div>
      </aside>

      {/* mobile / tablet top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-panel/90 px-4 backdrop-blur lg:hidden">
        <button type="button" onClick={() => setOpen(true)} aria-label="Open menu"
          className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg">
          <Icon name="menu" size={20} />
        </button>
        <Brand />
        {page && <span className="ml-auto truncate text-sm text-muted">{page.label}</span>}
      </header>

      {/* mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
          <div className="toast-in absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-panel shadow-lg">
            <div className="flex items-center justify-between px-5 pt-4 pb-5">
              <Brand />
              <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
                className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg">
                <Icon name="x" size={18} />
              </button>
            </div>
            <CameraSwitch />
            <div className="flex-1 overflow-y-auto px-3"><Links path={path} onPick={() => setOpen(false)} /></div>
            <div className="p-3"><DeviceCard /><LogoutButton /></div>
          </div>
        </div>
      )}
    </>
  );
}
