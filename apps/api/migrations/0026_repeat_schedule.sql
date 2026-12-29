-- Repeating tasks: an end date, and the next one created on schedule even when the last is not done.
-- repeat_until: the last day the task may repeat on (inclusive), or NULL for no end.
-- repeat_next_id: the task that carries the repeat on. Set once, so no task is ever followed by two. It is not a
-- foreign key on purpose: the task-delete route decides what happens to the repeat when the next one is deleted.
ALTER TABLE tasks ADD COLUMN repeat_until TEXT;
ALTER TABLE tasks ADD COLUMN repeat_next_id TEXT;
-- Tasks that already have a next one (created on completion until now) are marked from the activity log, unless that one was deleted.
UPDATE tasks SET repeat_next_id = e.next_id
FROM (SELECT json_extract(detail, '$.recurredFrom') AS from_id, max(entity_id) AS next_id FROM activity_events
      WHERE entity_type = 'task' AND action = 'created' AND detail LIKE '{"recurredFrom"%'
        AND entity_id IN (SELECT id FROM tasks) GROUP BY 1) AS e
WHERE tasks.id = e.from_id AND tasks.recurrence IS NOT NULL;
-- What the 10-minute job looks for, so each run reads only the tasks that are due a next one.
CREATE INDEX idx_tasks_repeat_due ON tasks(due_date) WHERE recurrence IS NOT NULL AND repeat_next_id IS NULL AND completed_at IS NULL AND parent_id IS NULL;
