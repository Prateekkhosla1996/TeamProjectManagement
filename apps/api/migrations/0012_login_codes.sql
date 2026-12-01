-- Emailed one-time codes for sign-in and sign-up. A row lives for ten minutes and is deleted the moment it is used.
-- The code itself is never stored, only a hash of (challenge id + code). For sign-up, the pending account waits in
-- `payload` and is created only after the code is entered, so nobody can claim an address they cannot read.
CREATE TABLE login_codes (
  id TEXT PRIMARY KEY,                 -- the secret challenge id the browser holds
  purpose TEXT NOT NULL CHECK (purpose IN ('login','register')),
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT,                        -- login only
  payload TEXT,                        -- register only: {"passwordHash","inviteToken"}
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  resends INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_login_codes_email ON login_codes(email, purpose);
CREATE INDEX idx_login_codes_exp ON login_codes(expires_at);
