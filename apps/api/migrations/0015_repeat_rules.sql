-- Repeating tasks can say which days they repeat on.
-- repeat_weekdays: for weekly tasks, the days as numbers 0 (Sunday) to 6 (Saturday), comma-separated, e.g. "1,3".
-- repeat_monthday: for monthly tasks, the day of the month (1 to 31), or -1 for the last day of the month.
-- Both are empty for tasks set up before this, which keep repeating from their due date as before.
ALTER TABLE tasks ADD COLUMN repeat_weekdays TEXT;
ALTER TABLE tasks ADD COLUMN repeat_monthday INTEGER;
