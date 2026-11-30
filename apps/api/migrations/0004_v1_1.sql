-- v1.1: custom fields, dependencies, recurring tasks, time tracking, saved views.
ALTER TABLE tasks ADD COLUMN estimate_min INTEGER;
ALTER TABLE tasks ADD COLUMN recurrence TEXT CHECK (recurrence IS NULL OR recurrence IN ('daily','weekly','monthly'));

CREATE TABLE custom_fields (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text','number','dropdown','date','checkbox','url','person')),
  options TEXT NOT NULL DEFAULT '[]',
  position REAL NOT NULL DEFAULT 0
);
CREATE INDEX idx_fields_list ON custom_fields(list_id, position);

CREATE TABLE custom_field_values (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field_id TEXT NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  PRIMARY KEY (task_id, field_id)
);

CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  blocked_by_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, blocked_by_id),
  CHECK (task_id != blocked_by_id)
);
CREATE INDEX idx_deps_blocker ON task_dependencies(blocked_by_id);

CREATE TABLE time_entries (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  duration_sec INTEGER,            -- NULL while the timer is running
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_time_task ON time_entries(task_id);
CREATE INDEX idx_time_running ON time_entries(user_id) WHERE duration_sec IS NULL;

CREATE TABLE saved_views (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_views_list ON saved_views(list_id);
