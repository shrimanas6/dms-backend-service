/*
  # Harden notification_records

  ## Overview
  Two corrections to `20260819130000_create_notification_records.sql`.

  ## Changes

  ### 1. Enable Row Level Security  (security fix)
  The table was created WITHOUT `ENABLE ROW LEVEL SECURITY`, unlike every other
  table in this project. Supabase grants `anon` and `authenticated` access to
  new tables in the `public` schema by default, so an un-RLS'd table is readable
  AND writable through PostgREST by anyone holding the publishable anon key.

  The original design note ("no browser-facing RLS policy is added because the
  frontend does not read this table") is correct about POLICIES but misses that
  RLS has to be ENABLED for the absence of a policy to mean "deny". With RLS on
  and no policies defined, every role is denied and only the service role - which
  bypasses RLS - can read or write the table. That is exactly the intent.

  ### 2. `kind` column
  The self-service "send test notification" actions in Settings now run through
  the same Notification_Service as the monthly reminder. Recording which of the
  two produced a row keeps the audit table honest - otherwise a burst of test
  sends is indistinguishable from real reminder traffic.

  ## Migration Safety
  Both statements are idempotent. Existing rows are backfilled to
  `kind = 'reminder'` by the column default, which is correct: every row written
  before this migration came from the monthly reminder path.
*/

-- ---------------------------------------------------------------------------
-- 1. Row Level Security
--
-- No policies are created on purpose. RLS with zero policies denies every role
-- except the service role, which bypasses RLS entirely.
-- ---------------------------------------------------------------------------

ALTER TABLE notification_records ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. kind column
-- ---------------------------------------------------------------------------

ALTER TABLE notification_records
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'reminder';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'notification_records_kind_check'
  ) THEN
    ALTER TABLE notification_records ADD CONSTRAINT notification_records_kind_check
      CHECK (kind IN ('reminder', 'test'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS notification_records_created_at_idx
  ON notification_records(created_at DESC);
