import { lazy, type ComponentType } from "react";

type Load<P = any> = () => Promise<{ default: ComponentType<P> }>;
const RELOADED = "teampm.reloadedForUpdate";

/**
 * Loads a page's code when it is needed. If the file is gone, the app was updated while this tab was open: reloading
 * the page gets the new version. That happens at most once a minute, so a real fault shows an error instead of
 * reloading again and again.
 */
export async function loadPage<P>(load: Load<P>): Promise<{ default: ComponentType<P> }> {
  try {
    return await load();
  } catch (e) {
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOADED)) || 0; } catch { throw e; /* cannot remember it, so do not risk a loop */ }
    if (!navigator.onLine || Date.now() - last < 60_000) throw e;
    try { sessionStorage.setItem(RELOADED, String(Date.now())); } catch { throw e; }
    location.reload();
    return new Promise(() => {}); // keep showing "Loading…" until the reload takes over
  }
}

export const lazyPage = <P,>(load: Load<P>) => Object.assign(lazy(() => loadPage(load)), { load });

/** Fetches a page's code ahead of time. A failure is ignored: opening the page tries again. */
export const preload = (page: { load: Load }) => { page.load().catch(() => {}); };
