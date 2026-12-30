-- Who opened the app on which day (in the workspace's time zone), for the owner's Usage page. One row per person per day:
-- when they first and last used it, how many separate visits, and how many times they signed in. Nothing about what they looked at.
CREATE TABLE user_days (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_at TEXT,
  last_at TEXT,
  visits INTEGER NOT NULL DEFAULT 0,
  sign_ins INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day, user_id)
) WITHOUT ROWID;
CREATE INDEX idx_user_days_user ON user_days(user_id);
