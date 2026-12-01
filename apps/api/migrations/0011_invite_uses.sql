-- Invite links: count how often each one was used, and let an invite be single-use.
-- (Revoking an invite simply deletes its row, so there is nothing to store for that.)
ALTER TABLE invites ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN max_uses INTEGER; -- NULL means no limit
