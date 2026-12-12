"use client";
// Theme (light / dark) and language (English / Gujarati) for the whole website, kept in localStorage.
// The theme is also put on <html data-theme> by an inline script in app/layout.tsx before the first paint.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { UI, type UiKey } from "@/lib/i18n";
import { THEME_KEY, LANG_KEY } from "@/lib/theme";

export type Lang = "en" | "gu";
export type Theme = "light" | "dark";

type Prefs = { lang: Lang; setLang: (l: Lang) => void; theme: Theme; setTheme: (t: Theme) => void; t: (k: UiKey) => string };
const Ctx = createContext<Prefs | null>(null);


export function PrefsProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("en");
  const [theme, setThemeState] = useState<Theme>("light");
  useEffect(() => {
    try {
      const l = localStorage.getItem(LANG_KEY) ?? localStorage.getItem("reports-lang");
      if (l === "gu") setLangState("gu");
    } catch { /* private mode */ }
    setThemeState(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { localStorage.setItem(LANG_KEY, l); } catch { /* ignore */ }
  }, []);
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  }, []);
  const t = useCallback((k: UiKey) => UI[lang][k] ?? UI.en[k], [lang]);
  return <Ctx.Provider value={{ lang, setLang, theme, setTheme, t }}>{children}</Ctx.Provider>;
}

export function usePrefs(): Prefs {
  const p = useContext(Ctx);
  if (!p) throw new Error("usePrefs outside PrefsProvider");
  return p;
}
