-- Password reset and the ability to end every session for an account.
-- Sessions carry the account's "session epoch"; bumping it (password change, reset, "sign out everywhere") ends them all.
ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;

-- Only a hash of each reset token is stored, so a copy of the database cannot be used to take over an account.
CREATE TABLE password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_by TEXT,            -- the admin who issued it, or NULL when the person asked by email
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_password_resets_user ON password_resets(user_id);
