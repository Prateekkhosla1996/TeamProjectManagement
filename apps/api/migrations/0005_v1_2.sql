-- v1.2: guest sharing, automations, docs, templates.
CREATE TABLE guest_spaces (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, space_id)
);
CREATE INDEX idx_guest_spaces_ws ON guest_spaces(workspace_id, user_id);

CREATE TABLE automations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('status_changed','task_created')),
  trigger_value TEXT,                       -- status id for status_changed
  action_type TEXT NOT NULL CHECK (action_type IN ('assign_user','set_priority','set_due_in_days','set_status')),
  action_value TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_automations_list ON automations(list_id, enabled);

CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_docs_space ON docs(space_id, updated_at);

CREATE TABLE task_docs (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, doc_id)
);
CREATE INDEX idx_task_docs_doc ON task_docs(doc_id);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_templates_ws ON templates(workspace_id);
