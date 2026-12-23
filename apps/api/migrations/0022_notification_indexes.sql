-- The inbox and the email check read every notification a person ever had. These let them read only the rows they need.
-- Newest first, for the inbox (it shows the latest 50):
CREATE INDEX IF NOT EXISTS idx_notifications_recent ON notifications(user_id, workspace_id, created_at);
-- The unread count, and marking everything read:
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id, workspace_id) WHERE read_at IS NULL;
-- How many emails a person was sent today (the daily cap):
CREATE INDEX IF NOT EXISTS idx_notifications_emailed ON notifications(user_id, emailed_at) WHERE emailed_at IS NOT NULL;
-- Replaced by the first two.
DROP INDEX IF EXISTS idx_notifications_user;
