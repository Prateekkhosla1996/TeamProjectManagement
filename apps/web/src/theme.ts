import { useSyncExternalStore } from "react";

/** "system" follows the device's light/dark setting. */
export type ThemePref = "light" | "dark" | "system";
const KEY = "teampm.theme";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch { return "system"; }
}
export const resolvedTheme = (pref = themePref()): "light" | "dark" => (pref === "system" ? (media().matches ? "dark" : "light") : pref);

function apply(animate: boolean) {
  const root = document.documentElement;
  const theme = resolvedTheme();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#141517" : "#f7f7f5");
  if (root.dataset.theme === theme) return;
  if (animate) {
    root.classList.add("theme-switching");
    window.setTimeout(() => root.classList.remove("theme-switching"), 250);
  }
  root.dataset.theme = theme;
}

export function setThemePref(pref: ThemePref) {
  try { if (pref === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, pref); } catch { /* private mode */ }
  apply(true);
  listeners.forEach((l) => l());
}

/** Keeps the page in step with the device when following the system, and with other tabs. */
export function initTheme() {
  apply(false);
  media().addEventListener("change", () => { if (themePref() === "system") { apply(true); listeners.forEach((l) => l()); } });
  window.addEventListener("storage", (e) => { if (e.key === KEY) { apply(true); listeners.forEach((l) => l()); } });
}

const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
/** The saved choice and what is showing now. */
export function useTheme(): { pref: ThemePref; theme: "light" | "dark" } {
  const pref = useSyncExternalStore(subscribe, themePref, () => "system" as ThemePref);
  return { pref, theme: resolvedTheme(pref) };
}
