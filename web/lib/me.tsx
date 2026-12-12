"use client";
// Who is logged in (from /api/me): username, role and company. The server decides what each login may see;
// this only shapes the menu and pages.
import { createContext, useContext, useEffect, useState } from "react";

export type Role = "superadmin" | "owner" | "admin" | "viewer";
export type MeInfo = {
  username: string; role: Role; builtin: boolean;
  company: { id: string; slug: string; name: string } | null;
  connected: boolean;                        // false = this company's cameras are not connected yet
  mustChangePassword?: boolean;              // true = new or reset login: must pick its own password first
};

const C = createContext<MeInfo | null>(null);

export function MeProvider({ children }: { children: React.ReactNode }) {
  const [me, setMe] = useState<MeInfo | null>(null);
  useEffect(() => {
    if (window.location.pathname === "/login" || window.location.pathname === "/admin/login") return;
    fetch("/api/me", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then(setMe).catch(() => {});
  }, []);
  return <C.Provider value={me}>{children}</C.Provider>;
}

/** null while loading (or on the login page). */
export const useMe = () => useContext(C);

export const ROLE_KEY = { superadmin: "roleSuperadmin", owner: "roleOwner", admin: "roleAdmin", viewer: "roleViewer" } as const;
