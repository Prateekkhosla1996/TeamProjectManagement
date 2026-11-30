-- Email notifications. Users opt in; nothing is sent to an address until its owner chooses a mode.
ALTER TABLE users ADD COLUMN email_mode TEXT NOT NULL DEFAULT 'off' CHECK (email_mode IN ('off','instant','digest'));
ALTER TABLE users ADD COLUMN email_enabled_at TEXT;

ALTER TABLE notifications ADD COLUMN emailed_at TEXT;
ALTER TABLE notifications ADD COLUMN email_attempts INTEGER NOT NULL DEFAULT 0;
-- Everything that exists today predates email support and must never be sent.
UPDATE notifications SET emailed_at = created_at;
CREATE INDEX idx_notifications_pending ON notifications(user_id, created_at) WHERE emailed_at IS NULL;

-- Local development only: the "log" provider records emails here instead of sending them.
CREATE TABLE email_log (
  id TEXT PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
