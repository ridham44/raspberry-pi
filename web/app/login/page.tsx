"use client";
import { useState } from "react";
import Button from "@/components/ui/Button";
import Icon from "@/components/ui/Icon";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error ?? "Login failed."); setBusy(false); return; }
      const next = new URLSearchParams(window.location.search).get("next") ?? "/";
      window.location.href = next.startsWith("/") && !next.startsWith("//") ? next : "/";      // only same-site paths
    } catch {
      setErr("Network error. Check the connection and try again."); setBusy(false);
    }
  };

  const field = "h-11 w-full rounded-[10px] border border-line-strong bg-subtle/60 px-3.5 text-[15px] outline-none " +
    "transition focus:border-accent focus:ring-[3px] focus:ring-[var(--ring)]";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-[var(--bg)] px-4 py-10">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(50rem_30rem_at_50%_-10%,color-mix(in_srgb,var(--accent)_14%,transparent),transparent)]" />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/netraiq-mark-256.png" alt="NetraIQ logo" className="h-16 w-auto" />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">NetraIQ</h1>
          <p className="mt-1 text-sm text-muted">AI video analytics · sign in to the dashboard</p>
        </div>
        <form onSubmit={submit} className="card space-y-4 p-7 shadow-lg" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="u" className="text-sm font-medium">Username</label>
            <input id="u" name="username" autoComplete="username" autoFocus required value={username}
              onChange={(e) => setUsername(e.target.value)} className={field} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="p" className="text-sm font-medium">Password</label>
            <div className="relative">
              <input id="p" name="password" type={show ? "text" : "password"} autoComplete="current-password" required
                value={password} onChange={(e) => setPassword(e.target.value)} className={`${field} pr-11`} />
              <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 grid w-11 place-items-center text-muted hover:text-fg">
                <Icon name={show ? "eyeOff" : "eye"} size={17} />
              </button>
            </div>
          </div>
          {err && (
            <p role="alert" className="flex items-center gap-2 rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">
              <Icon name="alert" size={15} />{err}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!username || !password}>
            Sign in
          </Button>
        </form>
        <p className="mt-6 text-center text-xs text-faint">Authorised users only.</p>
      </div>
    </div>
  );
}
