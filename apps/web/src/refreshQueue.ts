/**
 * Collects "something changed" hints and reloads once per burst. A single change shows up almost at once; when changes keep
 * coming, reloads are at least `gapMs` apart. While the tab is hidden nothing reloads: the hints wait until it is looked at.
 */
export function createRefreshQueue<G>(opts: { run: (groups: G[]) => void; isVisible: () => boolean; quickMs?: number; gapMs?: number }) {
  const { run, isVisible, quickMs = 300, gapMs = 4000 } = opts;
  const pending = new Set<G>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRun = -Infinity;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.size || !isVisible()) return;
    const groups = [...pending];
    pending.clear();
    lastRun = Date.now();
    run(groups);
  };
  return {
    add(groups: readonly G[]) {
      groups.forEach((g) => pending.add(g));
      if (timer !== undefined || !pending.size || !isVisible()) return;
      timer = setTimeout(flush, Math.max(quickMs, lastRun + gapMs - Date.now()));
    },
    /** Reload whatever is waiting right away (the tab was just opened again). */
    flush,
    stop() { clearTimeout(timer); timer = undefined; },
  };
}
