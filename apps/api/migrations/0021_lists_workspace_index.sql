-- The sidebar, dashboard and connector look up a workspace's lists by workspace; without this every list was read each time.
CREATE INDEX IF NOT EXISTS idx_lists_ws ON lists(workspace_id, position);
