-- The daily digest now goes out at 9:00 in each person's workspace time zone, from the 10-minute job.
-- This is the local date of the last digest, so nobody gets two on the same day.
ALTER TABLE users ADD COLUMN digest_sent_on TEXT;
