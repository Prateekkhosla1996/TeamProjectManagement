-- The AI-written brief on the dashboard: one per workspace and local day (YYYY-MM-DD). A row without a body is being written or has failed.
CREATE TABLE IF NOT EXISTS ai_briefs (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  body TEXT,
  model TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  claimed_at TEXT NOT NULL,
  written_at TEXT,
  PRIMARY KEY (workspace_id, day)
);
