# Operations guide (internal beta)

Everything here runs on free Cloudflare tiers. Limits and features change, so confirm current Workers and D1 limits in Cloudflare's docs before relying on a number.

## 1. First deploy

```powershell
npx wrangler login
npx wrangler d1 create team-pm
# paste the printed database_id into apps/api/wrangler.jsonc
npm run db:migrate:remote -w @team-pm/api
```

Create a strong signing secret (32+ characters; the API refuses to run with less) and store it as a secret, never in the repo:

```powershell
$bytes = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [Convert]::ToBase64String($bytes)
npx wrangler secret put JWT_SECRET -c apps/api/wrangler.jsonc
```

Then deploy:

```powershell
npm run deploy
```

## 2. Signing people up

Production is **invite-only** (`SIGNUP=invite-only` in `wrangler.jsonc`). The first account created becomes the workspace owner; everyone after that needs an invite link from **Members > Create invite link** (7-day expiry). Send links privately. Local dev uses `SIGNUP=open` from `.dev.vars`.

Do not set `DEV_ALLOW_IP_HEADER` in production. It exists only so local tests can simulate different clients.

## 3. Built-in protections

| Area | What is in place |
| --- | --- |
| Sign-in | PBKDF2 password hashing; 8 attempts per account and 40 per IP per 15 minutes, then HTTP 429 |
| Sign-up | 15 attempts per IP per hour; invite-only in production |
| Access control | Every route checks workspace membership and role on the server; non-members get 404 |
| Requests | Bodies over 100 KB rejected; inputs validated with zod |
| Responses | `Cache-Control: no-store`, `nosniff`, `X-Frame-Options: DENY` on the API; CSP and friends on the web app (`apps/web/public/_headers`) |
| Large lists | A list view loads at most 2,000 top-level tasks (open work first) and tells the user when it is truncated |
| Crashes | A UI error boundary shows a reload prompt instead of a blank page |
| Dependencies | `npm audit --omit=dev` reports 0 known vulnerabilities |

Known limits to be aware of during beta: tokens live 14 days and cannot be revoked individually (removing a member cuts access immediately because roles are checked on every request; changing a password does not log out other devices); tokens are kept in browser storage, so any XSS bug would expose them (the CSP and React escaping are the defenses); guests are read-only and only see the spaces an admin shares with them (Members > Spaces); they cannot comment yet.

## 3a. Email notifications

The app can email people when they are assigned, mentioned, or a followed task gets a comment, plus due-soon and overdue reminders. It is **off until you connect an email provider**, because sending needs an account that only you can create. Until then, the Account page tells people email is not available, and everything still works in the Inbox.

**How it behaves**

- Each person chooses **Off** (the default), **Instant**, or **Daily digest** under Account. Nothing is sent to an address until its owner opts in, and only updates made after opting in are emailed.
- Instant emails go out right after the change that caused them. Each person gets at most 30 instant emails a day (this protects the free quota); anything over the cap goes out on a later day's run.
- The daily digest and the due-soon/overdue reminders go out from the 06:00 UTC cron job.
- Failed sends are retried up to 3 times. Emails contain the task title and the name of the person who acted, and link back to the task.

**Set up with Brevo** (free plan; check Brevo's current daily limit)

1. Create a Brevo account and verify a sender address (Senders & IP, then add a sender and click the link they email you). A personal address works, no domain is needed.
2. Create an API key (SMTP & API, then API keys).
3. In `apps/api/wrangler.jsonc`, add to `vars`: `"EMAIL_PROVIDER": "brevo"` and `"EMAIL_FROM": "Team PM <your-verified-address>"`.
4. Store the key as a secret and deploy:
   ```powershell
   cd apps/api
   npx wrangler secret put EMAIL_API_KEY
   npm run deploy
   ```

**Resend** also works (`"EMAIL_PROVIDER": "resend"`). On its free plan you can only send to other people after verifying a domain you own, so Brevo is simpler for a small team.

**Good to know**

- Email addresses are not verified at sign-up (people join by invite link), so only invite people you trust. Each person can switch email off themselves.
- Emails pass through the provider, so they see task titles and names. Do not turn this on if that is a concern.
- Never set `EMAIL_PROVIDER` to `log` in production. It is for local testing only and stores email bodies in the database.
- To check delivery, look at the provider's dashboard, and at `npx wrangler tail team-pm` for lines starting `email send failed`.

## 4. Backups and recovery

- **Export (do this weekly during beta):**
  ```powershell
  npx wrangler d1 export team-pm --remote --output backup-$(Get-Date -Format yyyy-MM-dd).sql -c apps/api/wrangler.jsonc
  ```
  Keep exports somewhere private (not in the repo; `*.sql` backups contain password hashes).
- **Point-in-time restore (D1 Time Travel):**
  ```powershell
  npx wrangler d1 time-travel info team-pm -c apps/api/wrangler.jsonc
  npx wrangler d1 time-travel restore team-pm --timestamp=<ISO time> -c apps/api/wrangler.jsonc
  ```
  The retention window depends on the plan; check it in Cloudflare's docs.
- **Restore test:** once before the beta starts, import an export into a scratch database to confirm it works.

## 5. Rotating the signing secret

`npx wrangler secret put JWT_SECRET` with a new value, then redeploy. Everyone is signed out and signs in again. Do this if the secret may have leaked.

## 6. Monitoring

- Cloudflare dashboard > Workers > team-pm: request volume, errors, CPU time.
- `npx wrangler tail team-pm` streams live logs (server errors are logged with `console.error`).
- Daily reminders run from the cron trigger in `wrangler.jsonc` (06:00 UTC). Check the dashboard's Triggers tab if reminders stop.

## 7. Beta checklist

- [ ] Deploy to production and confirm sign-up is invite-only (a second account without a link is refused)
- [ ] Take an export and test-restore it
- [ ] Invite the team; have each person create, assign, comment on and complete a real task
- [ ] Move one real project in (create the list, add tasks manually or by script)
- [ ] Run `node apps/api/scripts/smoke.mjs` against a local copy after every change
- [ ] Triage feedback from the GitHub issues link under **Account** weekly
- [ ] Review the success metrics in the PRD at day 30 and day 90
