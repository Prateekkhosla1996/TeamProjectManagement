// "team-pm-near-db": a relay that only decides where the API runs. Cloudflare places this Worker next to the database
// (see wrangler.jsonc here), and it hands each request straight back to team-pm's `Api` entrypoint, which then runs in
// the same place. It holds no data, secrets or logic, and has no public address: only team-pm can call it.
export default {
  fetch: (request: Request, env: { API: Fetcher }) => env.API.fetch(request),
};
