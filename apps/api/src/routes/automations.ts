// List automations.
// Split out of index.ts; see index.ts for the order the parts are registered in.
import { one, param, need, parse, uid } from "../core";
import type { AppCtx, App } from "../core";
import { createAutomationSchema, MAX_AUTOMATIONS_PER_LIST, PRIORITIES, patchAutomationSchema } from "@team-pm/shared";
import type { Role } from "@team-pm/shared";
import { HTTPException } from "hono/http-exception";

export function registerAutomations(app: App) {

  // ---------- automations ----------
  app.post("/api/lists/:id/automations", async (c: AppCtx) => {
    const l = await one<any>(c, "SELECT * FROM lists WHERE id = ?", param(c, "id"));
    await need(c, l.workspace_id, "admin");
    const b = await parse(c, createAutomationSchema);
    const bad = (m: string) => new HTTPException(400, { message: m });
    const count = await c.env.DB.prepare("SELECT count(*) AS n FROM automations WHERE list_id = ?").bind(l.id).first<{ n: number }>();
    if (count!.n >= MAX_AUTOMATIONS_PER_LIST) throw bad(`A list can have at most ${MAX_AUTOMATIONS_PER_LIST} automations`);
    const inList = async (statusId: string) => !!(await c.env.DB.prepare("SELECT 1 AS x FROM statuses WHERE id = ? AND list_id = ?").bind(statusId, l.id).first());
    if (b.triggerType === "status_changed" && b.triggerValue && !(await inList(b.triggerValue))) throw bad("Trigger status is not in this list");
    switch (b.actionType) {
      case "assign_user": {
        const m = await c.env.DB.prepare("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?").bind(l.workspace_id, b.actionValue).first<{ role: Role }>();
        if (!m || m.role === "guest") throw bad("Choose a member of this workspace");
        break;
      }
      case "set_priority": if (!(PRIORITIES as readonly string[]).includes(b.actionValue)) throw bad("Invalid priority"); break;
      case "set_due_in_days": if (!/^\d{1,3}$/.test(b.actionValue) || Number(b.actionValue) > 365) throw bad("Enter a number of days from 0 to 365"); break;
      case "set_status": if (!(await inList(b.actionValue))) throw bad("Target status is not in this list"); break;
    }
    const id = uid();
    await c.env.DB.prepare(
      "INSERT INTO automations (id, workspace_id, list_id, name, trigger_type, trigger_value, action_type, action_value, created_by) VALUES (?,?,?,?,?,?,?,?,?)",
    ).bind(id, l.workspace_id, l.id, b.name, b.triggerType, b.triggerType === "status_changed" ? b.triggerValue ?? null : null, b.actionType, b.actionValue, c.get("userId")).run();
    return c.json({ id }, 201);
  });

  app.patch("/api/automations/:id", async (c: AppCtx) => {
    const a = await one<any>(c, "SELECT * FROM automations WHERE id = ?", param(c, "id"));
    await need(c, a.workspace_id, "admin");
    const b = await parse(c, patchAutomationSchema);
    await c.env.DB.prepare("UPDATE automations SET enabled = ?, name = ? WHERE id = ?").bind(b.enabled === undefined ? a.enabled : b.enabled ? 1 : 0, b.name ?? a.name, a.id).run();
    return c.json({ ok: true });
  });

  app.delete("/api/automations/:id", async (c: AppCtx) => {
    const a = await one<any>(c, "SELECT * FROM automations WHERE id = ?", param(c, "id"));
    await need(c, a.workspace_id, "admin");
    await c.env.DB.prepare("DELETE FROM automations WHERE id = ?").bind(a.id).run();
    return c.json({ ok: true });
  });
}
