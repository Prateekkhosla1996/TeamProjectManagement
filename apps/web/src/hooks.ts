import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Tag } from "@team-pm/shared";
import { api } from "./api";

/** True while the CSS media query matches, and updates when it changes (for example on rotating a phone). */
export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== "undefined" && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/** Below Tailwind's "md" breakpoint: the layout where the sidebar becomes a slide-out menu. */
export const useIsPhone = () => useMediaQuery("(max-width: 767px)");

/** The workspace's tags, plus a lookup by id. Counting the tasks under each tag is slow, so only ask for it where it is shown. */
export function useTags(wid: string, withCounts = false) {
  const q = useQuery({
    queryKey: withCounts ? ["tags", wid, "counts"] : ["tags", wid],
    queryFn: () => api.tags(wid, withCounts),
    enabled: !!wid,
    ...(withCounts ? { staleTime: 0 } : {}),
  });
  const tags: Tag[] = q.data?.tags ?? [];
  const byId = useMemo(() => new Map(tags.map((t) => [t.id, t])), [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  return { tags, byId, loading: q.isLoading };
}

const SEEN_EVERY_MS = 15 * 60_000;
/**
 * Tells the server that someone is using the app, for the owner's Usage page: when it opens, when its tab is shown again,
 * and on a click or key press, at most every 15 minutes or once more when a new day has begun. A tab nobody looks at says nothing.
 */
export function useSeen(wid: string, enabled: boolean) {
  useEffect(() => {
    if (!wid || !enabled) return;
    let last = 0, day = "";
    const tell = () => {
      const now = Date.now(), today = new Date().toDateString();
      if (document.visibilityState !== "visible" || (now - last < SEEN_EVERY_MS && day === today)) return;
      last = now; day = today;
      api.seen(wid).catch(() => {}); // only a statistic: never worth an error on screen
    };
    tell();
    const events = ["pointerdown", "keydown"] as const;
    document.addEventListener("visibilitychange", tell);
    events.forEach((e) => window.addEventListener(e, tell, { passive: true }));
    return () => { document.removeEventListener("visibilitychange", tell); events.forEach((e) => window.removeEventListener(e, tell)); };
  }, [wid, enabled]);
}
