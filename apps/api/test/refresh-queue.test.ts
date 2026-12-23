import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefreshQueue } from "../../web/src/refreshQueue";

describe("refresh queue", () => {
  let visible = true;
  let runs: string[][] = [];
  const make = () => createRefreshQueue<string>({ run: (g) => runs.push(g), isVisible: () => visible });
  beforeEach(() => { vi.useFakeTimers(); visible = true; runs = []; });
  afterEach(() => vi.useRealTimers());

  it("shows a single change quickly", () => {
    make().add(["content"]);
    vi.advanceTimersByTime(300);
    expect(runs).toEqual([["content"]]);
  });
  it("groups a steady stream of changes and never loses the last one", () => {
    const q = make();
    for (let i = 0; i < 100; i++) { q.add(["content"]); vi.advanceTimersByTime(200); } // 20 seconds, 5 changes a second
    q.add(["tags"]);
    vi.advanceTimersByTime(4000);
    expect(runs.length).toBeLessThanOrEqual(7);
    expect(runs.at(-1)).toContain("tags");
  });
  it("waits while the tab is hidden, then reloads only what changed", () => {
    const q = make();
    visible = false;
    q.add(["content"]); q.add(["content", "inbox"]);
    vi.advanceTimersByTime(60_000);
    expect(runs).toEqual([]);
    visible = true;
    q.flush();
    expect(runs).toEqual([["content", "inbox"]]);
  });
  it("keeps a change that was waiting when the tab was hidden", () => {
    const q = make();
    q.add(["content"]);
    visible = false;
    vi.advanceTimersByTime(1000);
    expect(runs).toEqual([]);
    visible = true;
    q.flush();
    expect(runs).toEqual([["content"]]);
  });
  it("does nothing on return when nothing changed, or after stopping", () => {
    const q = make();
    q.flush();
    q.add(["content"]); q.stop();
    vi.advanceTimersByTime(10_000);
    expect(runs).toEqual([]);
  });
});
