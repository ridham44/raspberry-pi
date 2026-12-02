"use client";
import { createContext, useCallback, useContext, useState } from "react";
import Icon from "./Icon";

type Kind = "success" | "error" | "info";
type T = { id: number; kind: Kind; title: string; body?: string };
const Ctx = createContext<(kind: Kind, title: string, body?: string) => void>(() => {});

/** Small toast notifications (bottom-right), auto-dismissed after 5 s. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<T[]>([]);
  const dismiss = (id: number) => setItems((x) => x.filter((t) => t.id !== id));
  const push = useCallback((kind: Kind, title: string, body?: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-3), { id, kind, title, body }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 5000);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-end gap-2 sm:left-auto sm:right-6 sm:bottom-6">
        {items.map((t) => (
          <div key={t.id} className="toast-in pointer-events-auto flex w-full max-w-sm gap-3 rounded-xl border border-line bg-panel p-3.5 shadow-lg">
            <Icon name={t.kind === "success" ? "checkCircle" : t.kind === "error" ? "alert" : "info"} size={18}
              className={t.kind === "success" ? "text-good" : t.kind === "error" ? "text-bad" : "text-accent"} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{t.title}</p>
              {t.body && <p className="mt-0.5 text-[13px] text-muted">{t.body}</p>}
            </div>
            <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss"
              className="grid h-6 w-6 place-items-center rounded-md text-faint hover:bg-subtle hover:text-fg">
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
