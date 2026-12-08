-- Name-only people: assignees who do not have an account (yet).
-- They are ordinary users rows with placeholder = 1, an email that is not an address ("placeholder:<id>")
-- and a password hash that never verifies, so nobody can sign in as one. They get no notifications or email.
ALTER TABLE users ADD COLUMN placeholder INTEGER NOT NULL DEFAULT 0;
