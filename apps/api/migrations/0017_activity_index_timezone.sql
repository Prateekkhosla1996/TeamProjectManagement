-- Weekly summaries read the activity log by workspace and date; the old index only covered one task's history.
CREATE INDEX IF NOT EXISTS idx_activity_ws_time ON activity_events(workspace_id, created_at);

-- Each workspace's time zone decides what "today" and "this week" mean for due dates, reminders and the dashboard.
-- Existing workspaces get India time, which is what the fixed 9:00 India reminder time already assumed.
ALTER TABLE workspaces ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
