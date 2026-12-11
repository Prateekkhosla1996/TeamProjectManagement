-- "Assigned by": who asked for the task. Usually an admin, or a name-only person (someone without an account).
-- Removing a name-only person clears it; merging one into an account moves it (members.ts).
ALTER TABLE tasks ADD COLUMN assigned_by TEXT REFERENCES users(id) ON DELETE SET NULL;
