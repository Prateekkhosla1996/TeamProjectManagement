-- Invites sent to one email address: only an account with that address can use them.
-- Plain invite links leave these empty and work for anyone with the link, as before.
ALTER TABLE invites ADD COLUMN email TEXT;
ALTER TABLE invites ADD COLUMN name TEXT;
CREATE INDEX IF NOT EXISTS invites_email ON invites (workspace_id, email);
