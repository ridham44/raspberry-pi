"use client";
// Notifications from the camera AI (fall, unknown person, smoking, fire): polled from /api/notifications.
// "Unread" = newer than the last time this browser opened the Notifications page (kept in localStorage).
// New ones also show as a desktop notification when the user allowed it.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePrefs } from "@/lib/prefs";
import type { UiKey } from "@/lib/i18n";

export type Kind = "fall" | "unknown_person" | "smoking" | "fire";
export type Notice = { id: string; kind: Kind; camera: string; key?: string; title: string; detail: string; at: string; ts: number; image?: string };

export const KIND: Record<Kind, { label: UiKey; title: UiKey; tone: "bad" | "warn" | "accent"; icon: "fall" | "user" | "smoke" | "flame" }> = {
  fire: { label: "kFire", title: "nTitleFire", tone: "bad", icon: "flame" },
  fall: { label: "kFall", title: "nTitleFall", tone: "bad", icon: "fall" },
  smoking: { label: "kSmoking", title: "nTitleSmoking", tone: "warn", icon: "smoke" },
  unknown_person: { label: "kUnknown", title: "nTitleUnknown", tone: "accent", icon: "user" },
};

const SEEN_KEY = "netraiq-notif-seen";
const POPPED_KEY = "netraiq-notif-popped";

type Ctx = { list: Notice[] | null; unread: number; markSeen: () => void; reload: () => void };
const C = createContext<Ctx>({ list: null, unread: 0, markSeen: () => {}, reload: () => {} });

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { t } = usePrefs();
  const [list, setList] = useState<Notice[] | null>(null);
  const [seen, setSeen] = useState(0);
  const tRef = useRef(t);
  tRef.current = t;

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/notifications", { cache: "no-store" });
      if (!r.ok) return;
      const items = ((await r.json()) as { notifications: Notice[] }).notifications ?? [];
      setList(items);
      // desktop pop-up for anything newer than what this browser already showed
      const popped = Number(localStorage.getItem(POPPED_KEY) ?? 0);
      const fresh = items.filter((a) => a.ts > popped);
      if (fresh.length) {
        localStorage.setItem(POPPED_KEY, String(Math.max(...fresh.map((a) => a.ts))));
        if (popped > 0 && typeof Notification !== "undefined" && Notification.permission === "granted") {
          for (const a of fresh.slice(0, 3)) {
            const n = new Notification(tRef.current(KIND[a.kind]?.title ?? "nNewToast").replace("{cam}", a.camera), {
              body: a.detail, tag: a.id, icon: "/netraiq-mark-256.png" });
            n.onclick = () => { window.focus(); window.location.href = "/notifications"; };
          }
        }
      }
    } catch { /* offline: try again next round */ }
  }, []);

  useEffect(() => {
    setSeen(Number(localStorage.getItem(SEEN_KEY) ?? 0));
    if (window.location.pathname === "/login") return;
    load();
    const i = setInterval(load, 15_000);
    return () => clearInterval(i);
  }, [load]);

  const markSeen = useCallback(() => {
    const top = Math.max(0, ...(list ?? []).map((a) => a.ts));
    if (top > 0) { localStorage.setItem(SEEN_KEY, String(top)); setSeen(top); }
  }, [list]);

  const unread = (list ?? []).filter((a) => a.ts > seen).length;
  return <C.Provider value={{ list, unread, markSeen, reload: load }}>{children}</C.Provider>;
}

export const useNotifications = () => useContext(C);
