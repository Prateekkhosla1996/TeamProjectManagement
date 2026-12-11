-- Tasks created straight into a done status used to get no completion time, so the dashboard and My Tasks missed them.
-- New ones get it at creation; existing ones get their last-edited time as the best estimate.
UPDATE tasks SET completed_at = COALESCE(updated_at, created_at)
WHERE completed_at IS NULL AND status_id IN (SELECT id FROM statuses WHERE category = 'done');
