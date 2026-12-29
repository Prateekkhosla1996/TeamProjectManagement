-- Departments: a name and colour that admins give to people. Each person is in one department at most, per workspace.
-- They are labels only and never change what someone can see or do. Deleting one leaves its people without a department.
CREATE TABLE departments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_departments_name ON departments(workspace_id, lower(name));
ALTER TABLE memberships ADD COLUMN department_id TEXT REFERENCES departments(id) ON DELETE SET NULL;
CREATE INDEX idx_memberships_department ON memberships(department_id);
