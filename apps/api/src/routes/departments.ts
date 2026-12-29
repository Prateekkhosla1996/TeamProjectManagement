// Departments: labels that admins and owners give to people. They never change what someone can see or do.
import { HTTPException } from "hono/http-exception";
import { TAG_COLORS, createDepartmentSchema, moveToDepartmentSchema, patchDepartmentSchema } from "@team-pm/shared";
import type { Department } from "@team-pm/shared";
import { logActivity, need, one, param, parse, uid } from "../core";
import type { App, AppCtx } from "../core";

const MAX_DEPARTMENTS = 50;

async function nameFree(c: AppCtx, wid: string, name: string, except = "") {
  const dup = await c.env.DB.prepare("SELECT 1 AS x FROM departments WHERE workspace_id = ? AND lower(name) = lower(?) AND id != ?").bind(wid, name, except).first();
  if (dup) throw new HTTPException(409, { message: `There is already a department called "${name}".` });
}
const find = (c: AppCtx, wid: string, id: string) => one<Department>(c, "SELECT id, name, color FROM departments WHERE id = ? AND workspace_id = ?", id, wid);

export function registerDepartments(app: App) {
  app.post("/api/workspaces/:wid/departments", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const { name, color } = await parse(c, createDepartmentSchema);
    await nameFree(c, wid, name);
    const { n } = await one<{ n: number }>(c, "SELECT count(*) AS n FROM departments WHERE workspace_id = ?", wid);
    if (n >= MAX_DEPARTMENTS) throw new HTTPException(400, { message: `A workspace can have at most ${MAX_DEPARTMENTS} departments.` });
    const d: Department = { id: uid(), name, color: color ?? TAG_COLORS[n % TAG_COLORS.length] };
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO departments (id, workspace_id, name, color) VALUES (?,?,?,?)").bind(d.id, wid, d.name, d.color),
      logActivity(c, wid, "department", d.id, "created", { name }),
    ]);
    return c.json(d, 201);
  });

  app.patch("/api/workspaces/:wid/departments/:id", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const b = await parse(c, patchDepartmentSchema);
    const old = await find(c, wid, param(c, "id"));
    const d: Department = { id: old.id, name: b.name ?? old.name, color: b.color ?? old.color };
    if (d.name !== old.name) await nameFree(c, wid, d.name, d.id);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE departments SET name = ?, color = ? WHERE id = ?").bind(d.name, d.color, d.id),
      ...(d.name !== old.name ? [logActivity(c, wid, "department", d.id, "renamed", { from: old.name, to: d.name })] : []),
    ]);
    return c.json(d);
  });

  app.delete("/api/workspaces/:wid/departments/:id", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const d = await find(c, wid, param(c, "id"));
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE memberships SET department_id = NULL WHERE workspace_id = ? AND department_id = ?").bind(wid, d.id),
      c.env.DB.prepare("DELETE FROM departments WHERE id = ?").bind(d.id),
      logActivity(c, wid, "department", d.id, "deleted", { name: d.name }),
    ]);
    return c.json({ ok: true });
  });

  // Moves people into a department, or out of theirs (departmentId null). Anyone can be moved, name-only people included.
  app.post("/api/workspaces/:wid/departments/move", async (c: AppCtx) => {
    const wid = param(c, "wid");
    await need(c, wid, "admin");
    const { departmentId, userIds } = await parse(c, moveToDepartmentSchema);
    const d = departmentId ? await find(c, wid, departmentId) : null;
    const ids = JSON.stringify([...new Set(userIds)]);
    const { n } = await one<{ n: number }>(c, "SELECT count(*) AS n FROM memberships WHERE workspace_id = ? AND user_id IN (SELECT value FROM json_each(?))", wid, ids);
    if (n !== new Set(userIds).size) throw new HTTPException(400, { message: "Someone you chose is no longer in this workspace. Refresh and try again." });
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE memberships SET department_id = ? WHERE workspace_id = ? AND user_id IN (SELECT value FROM json_each(?))").bind(d?.id ?? null, wid, ids),
      logActivity(c, wid, "department", d?.id ?? "none", "people_moved", { name: d?.name ?? null, userIds: [...new Set(userIds)] }),
    ]);
    return c.json({ ok: true });
  });
}
