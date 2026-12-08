-- Push notifications (Web Push). Email is not affected.

-- One row per browser or phone that turned push on. The endpoint and keys come from the browser.
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_sent_at TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);

-- Assignments and mentions are pushed from the notifications table; pushed_at marks the ones already handled.
-- Everything that exists today counts as handled, so turning push on never replays old notifications.
ALTER TABLE notifications ADD COLUMN pushed_at TEXT;
UPDATE notifications SET pushed_at = created_at;
CREATE INDEX idx_notifications_unpushed ON notifications(created_at) WHERE pushed_at IS NULL;

-- Deadline reminders are push-only (they add nothing to email or the Inbox). One row per reminder sent,
-- so each person gets each reminder once: "due tomorrow", "due today" and "overdue".
CREATE TABLE push_reminders_sent (
  key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Local development only (PUSH_PROVIDER=log): what would have been pushed, for the automated checks.
CREATE TABLE push_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
