// Entry point of the HTTP API. The routes live in ./routes/*, shared pieces in ./core and scheduled work in ./jobs.
// Requests are matched in the order things are registered here, so keep this order: the public routes in
// registerAuth come before its sign-in check, and everything registered after that check requires a signed-in person.
import { app, registerHardening } from "./core";
import type { Env } from "./core";
import { sendPendingPushes, runPushReminders } from "./pushJobs";
import { DAILY_CRON, runLocalDaily } from "./jobs";
import { runRepeats } from "./repeats";
import { runBriefs } from "./brief";
import { forgetOldDays } from "./usage";
import { registerAuth } from "./routes/auth";
import { registerConnector } from "./routes/connector";
import { registerPush } from "./routes/push";
import { registerMembers } from "./routes/members";
import { registerDepartments } from "./routes/departments";
import { registerSpaces } from "./routes/spaces";
import { registerTasks } from "./routes/tasks";
import { registerComments } from "./routes/comments";
import { registerTaskExtras } from "./routes/taskExtras";
import { registerActivity } from "./routes/activity";
import { registerAutomations } from "./routes/automations";
import { registerDashboard } from "./routes/dashboard";
import { registerDocs } from "./routes/docs";

registerHardening(app);
registerAuth(app);
registerConnector(app);
registerPush(app);
registerMembers(app);
registerDepartments(app);
registerSpaces(app);
registerTasks(app);
registerComments(app);
registerTaskExtras(app);
registerActivity(app);
registerAutomations(app);
registerDashboard(app);
registerDocs(app);

app.notFound((c) => c.json({ error: { message: "Not found" } }, 404));
/** The Hono app itself (routes and middleware), for tests that inspect it. */
export { app as honoApp };

export default {
  fetch: app.fetch,
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    // Every 10 minutes: push anything not pushed yet, and the day's deadline reminders once their time has come.
    ctx.waitUntil((async () => { await sendPendingPushes(env); await runPushReminders(env); })().catch((e) => console.error("push job failed:", (e as Error).message)));
    // Every 10 minutes too: Inbox reminders and the daily digest, once it is 9:00 in each workspace's time zone.
    ctx.waitUntil(runLocalDaily(env).catch((e) => console.error("daily job failed:", (e as Error).message)));
    // The next copy of each repeating task whose day has passed without it being done.
    ctx.waitUntil(runRepeats(env).then(() => undefined, (e) => console.error("repeat job failed:", (e as Error).message)));
    // And the day's AI brief, on its own so that trouble at the AI provider never touches reminders or digests.
    if (event.cron !== DAILY_CRON) ctx.waitUntil(runBriefs(env).then(() => undefined, (e) => console.error("brief job failed:", (e as Error).message)));
    if (event.cron !== DAILY_CRON) return;
    ctx.waitUntil(
      (async () => {
        await env.DB.prepare("DELETE FROM login_codes WHERE expires_at < ?").bind(new Date(Date.now() - 3600_000).toISOString()).run();
        await forgetOldDays(env);
      })().catch((e) => console.error("scheduled job failed:", (e as Error).message)),
    );
  },
};
export type { Env } from "./core";
export { runRepeats } from "./repeats";
export { addInterval, wsTimezone } from "./core";
export { runReminders, runLocalDaily, sendPendingEmails, DAILY_CRON } from "./jobs";
