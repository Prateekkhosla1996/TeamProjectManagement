// The web app's built files (/assets/*). Their names change with their content, so browsers may keep them for a year.
// For a moment after a deploy, some of Cloudflare's servers do not have the new files yet. The single-page setting then
// answers with index.html, and a browser would keep that in place of the script: a blank page until the next deploy.
// So a missing file is answered with "not found", which must not be kept.
export async function appFile(request: Request, assets: Pick<Fetcher, "fetch">): Promise<Response> {
  const res = await assets.fetch(request);
  if (res.status !== 404 && !res.headers.get("Content-Type")?.startsWith("text/html")) return res;
  return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
