// Shared by the server layout and the client prefs: storage keys and the pre-paint theme script.
export const THEME_KEY = "netraiq-theme";
export const LANG_KEY = "netraiq-lang";

/** Runs before React: applies the saved theme (or the system's) so the page never flashes the wrong one. */
export const themeScript = `try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}`;
