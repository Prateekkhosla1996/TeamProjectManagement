import { useEffect, useState } from "react";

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
