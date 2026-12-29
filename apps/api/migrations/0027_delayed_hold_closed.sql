-- Delayed, On hold and Closed. Kept on the task itself (its ordinary status stays underneath, so it can carry on where it was),
-- and on a space or list for a whole project. The app shows them as built-in statuses of every list.
ALTER TABLE tasks ADD COLUMN state TEXT CHECK (state IN ('delayed', 'on_hold', 'closed'));
ALTER TABLE tasks ADD COLUMN state_reason TEXT;
ALTER TABLE tasks ADD COLUMN state_by TEXT;
ALTER TABLE tasks ADD COLUMN state_at TEXT;
ALTER TABLE tasks ADD COLUMN check_on TEXT;
ALTER TABLE spaces ADD COLUMN state TEXT CHECK (state IN ('delayed', 'on_hold', 'closed'));
ALTER TABLE spaces ADD COLUMN state_reason TEXT;
ALTER TABLE spaces ADD COLUMN state_by TEXT;
ALTER TABLE spaces ADD COLUMN state_at TEXT;
ALTER TABLE lists ADD COLUMN state TEXT CHECK (state IN ('delayed', 'on_hold', 'closed'));
ALTER TABLE lists ADD COLUMN state_reason TEXT;
ALTER TABLE lists ADD COLUMN state_by TEXT;
ALTER TABLE lists ADD COLUMN state_at TEXT;
CREATE INDEX idx_tasks_state ON tasks(workspace_id, state) WHERE state IS NOT NULL;
