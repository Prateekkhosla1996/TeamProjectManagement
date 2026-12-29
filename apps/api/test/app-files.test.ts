import { describe, expect, it } from "vitest";
import { appFile } from "../src/appFiles";

const YEAR = "public, max-age=31536000, immutable";
const get = (status: number, type: string | null) =>
  appFile(new Request("https://x.test/assets/index-abc.js"), { fetch: (async () => new Response(status === 304 ? null : "body", { status, headers: { "Cache-Control": YEAR, ...(type && { "Content-Type": type }) } })) as any });

describe("the web app's built files", () => {
  it("passes a file that exists through unchanged", async () => {
    const r = await get(200, "text/javascript");
    expect([r.status, r.headers.get("Cache-Control"), await r.text()]).toEqual([200, YEAR, "body"]);
  });
  it("passes 'not changed' through", async () => expect((await get(304, null)).status).toBe(304));
  it("never lets a browser keep the page that stands in for a missing file", async () => {
    for (const r of [await get(200, "text/html; charset=utf-8"), await get(404, null)])
      expect([r.status, r.headers.get("Cache-Control"), await r.text()]).toEqual([404, "no-store", "Not found"]);
  });
});
