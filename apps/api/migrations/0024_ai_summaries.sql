-- Summaries people asked for on the dashboard, kept for a while so that asking again does not call the AI again.
-- scope: "" for the whole workspace, "space:<id>" or "list:<id>". Days are the workspace's local days, both included.
CREATE TABLE IF NOT EXISTS ai_summaries (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  body TEXT NOT NULL,
  written_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, scope, from_day, to_day)
);
