-- First-time-user onboarding: whether the welcome tour was seen and whether the getting-started checklist was hidden.
-- Everyone who already has an account is marked as done so only new people see the tour.
ALTER TABLE users ADD COLUMN onboarding_tour_at TEXT;
ALTER TABLE users ADD COLUMN onboarding_hidden_at TEXT;
UPDATE users SET onboarding_tour_at = datetime('now'), onboarding_hidden_at = datetime('now');
