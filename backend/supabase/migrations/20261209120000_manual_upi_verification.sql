/*
  # Manual UPI payment verification

  ## Overview
  Donations are paid straight into the temple's own UPI ID. There is no payment
  gateway to confirm them, so a person in the temple office does it:

    1. The devotee pays from their UPI app, then submits the amount and the
       12-digit UPI reference number (UTR) their app shows.
       -> a row with status 'pending' ("awaiting verification").
    2. An admin finds that UTR and amount in the temple's bank statement or UPI
       app and either VERIFIES it (-> 'paid') or REJECTS it (-> 'rejected',
       with a reason the devotee can see).

  Replaces the UPIGateway design (dynamic QR + status polling), which was never
  applied to the database. Its migration was removed in the same change.

  ## Depends on
  20260819120000_add_razorpay_payment_fields.sql (status, amount_paise, paid_at,
  updated_at and the SELECT-only RLS on donations).

  ## Changes

  ### `donations` - new columns
  - `payment_channel`  (text NOT NULL) - 'razorpay' (legacy rows) | 'manual_upi'
  - `utr_number`       (text) - the 12-digit UPI reference the devotee submitted
  - `reviewed_by`      (uuid) - the admin who verified or rejected the donation
  - `reviewed_at`      (timestamptz) - when they did
  - `rejection_reason` (text) - shown to the devotee in their History

  ### Status
  Adds 'rejected'. For manual UPI rows the lifecycle is:
      pending -> paid       (verified)
      pending -> rejected   (not found in the bank statement, wrong amount, ...)
      rejected -> paid      (admin found it after all)
      paid -> rejected      (admin verified by mistake)

  ### `admin_users` - new table
  One row per temple-office account allowed into the admin dashboard. There is
  no UI to grant access on purpose; add an admin from the Supabase SQL editor:

      INSERT INTO admin_users (user_id)
      SELECT id FROM profiles WHERE email = 'office@example.com';

  A separate table rather than a `role` column on `profiles`, because the
  existing "Users can update own profile" policy lets a devotee update every
  column of their own profile row, including any role column added to it.

  ### `admin_donation_stats(timestamptz)` - new function
  Totals for the admin dashboard, computed in the database. Summing in Node
  would silently stop at PostgREST's 1,000-row response cap.

  ## Security
  - `donations` RLS is unchanged: devotees may SELECT their own rows and write
    nothing. Every write goes through the backend's service role.
  - `admin_users`: RLS on, one SELECT policy (a user may see only their own
    row, which is how the frontend decides whether to show the Admin link).
    No write policies, so only the service role / SQL editor can grant access.
    The backend re-checks this table on every admin request; the frontend
    check is cosmetic.
  - `admin_donation_stats` is executable by the service role only.

  ## Migration safety
  No column is dropped and no existing data is rewritten. Existing rows are
  backfilled to payment_channel = 'razorpay' by the initial DEFAULT, which is
  then flipped to 'manual_upi' for new rows.
*/

-- ---------------------------------------------------------------------------
-- 1. New columns
-- ---------------------------------------------------------------------------

-- Two-step default, as with `status` in 20260819120000: every existing row is
-- backfilled as 'razorpay' in one statement, then new rows default to the
-- manual channel.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS payment_channel text NOT NULL DEFAULT 'razorpay';
ALTER TABLE donations ALTER COLUMN payment_channel SET DEFAULT 'manual_upi';

ALTER TABLE donations ADD COLUMN IF NOT EXISTS utr_number       text;
ALTER TABLE donations ADD COLUMN IF NOT EXISTS reviewed_by      uuid REFERENCES profiles(id) ON DELETE SET NULL;
ALTER TABLE donations ADD COLUMN IF NOT EXISTS reviewed_at      timestamptz;
ALTER TABLE donations ADD COLUMN IF NOT EXISTS rejection_reason text;

-- ---------------------------------------------------------------------------
-- 2. Status: allow 'rejected'
--
-- DROP + ADD, not the IF NOT EXISTS idiom: donations_status_check already
-- exists, so that idiom would silently leave the old value list in place.
-- ---------------------------------------------------------------------------

ALTER TABLE donations DROP CONSTRAINT IF EXISTS donations_status_check;
ALTER TABLE donations ADD CONSTRAINT donations_status_check
  CHECK (status IN ('created', 'pending', 'paid', 'failed', 'refunded', 'rejected'));

-- ---------------------------------------------------------------------------
-- 3. Row rules
--
-- Each CHECK tests IS NOT NULL explicitly: a CHECK whose expression evaluates
-- to NULL passes, so `utr_number ~ '...'` alone would accept a missing UTR.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donations_payment_channel_check') THEN
    ALTER TABLE donations ADD CONSTRAINT donations_payment_channel_check
      CHECK (payment_channel IN ('razorpay', 'manual_upi'));
  END IF;

  -- A manual donation without a reference can never be verified.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donations_manual_upi_requires_utr') THEN
    ALTER TABLE donations ADD CONSTRAINT donations_manual_upi_requires_utr
      CHECK (payment_channel <> 'manual_upi' OR (utr_number IS NOT NULL AND utr_number ~ '^[0-9]{12}$'));
  END IF;

  -- The devotee is shown this reason; a rejection without one is a dead end.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donations_rejected_requires_reason') THEN
    ALTER TABLE donations ADD CONSTRAINT donations_rejected_requires_reason
      CHECK (status <> 'rejected' OR (rejection_reason IS NOT NULL AND length(btrim(rejection_reason)) > 0));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Indexes
-- ---------------------------------------------------------------------------

-- One live claim per UTR. A second devotee submitting the same reference gets a
-- clear "already submitted" instead of creating a duplicate the office might
-- verify twice. Rejected rows are excluded so a devotee whose submission was
-- rejected (say, for a typo in the amount) can submit the same UTR again.
CREATE UNIQUE INDEX IF NOT EXISTS donations_utr_active_key
  ON donations(utr_number)
  WHERE utr_number IS NOT NULL AND status IN ('pending', 'paid', 'refunded');

-- The admin queues: "pending, oldest first" and "all, newest first".
CREATE INDEX IF NOT EXISTS donations_status_created_idx
  ON donations(status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 5. admin_users
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS admin_users (
  user_id    uuid PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can read their own admin row" ON admin_users;
CREATE POLICY "Admins can read their own admin row"
  ON admin_users FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 6. Dashboard totals
--
-- SECURITY INVOKER: the service role bypasses RLS and so sees every row. Nobody
-- else may execute it - Supabase grants EXECUTE on new public functions to anon
-- and authenticated by default, so that grant is revoked explicitly.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION admin_donation_stats(p_month_start timestamptz)
RETURNS TABLE (
  pending_count bigint,
  pending_paise bigint,
  month_count   bigint,
  month_paise   bigint,
  total_count   bigint,
  total_paise   bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    count(*) FILTER (WHERE status = 'pending'),
    COALESCE(sum(COALESCE(amount_paise, round(amount * 100)::bigint)) FILTER (WHERE status = 'pending'), 0)::bigint,
    count(*) FILTER (WHERE status = 'paid' AND paid_at >= p_month_start),
    COALESCE(sum(COALESCE(amount_paise, round(amount * 100)::bigint)) FILTER (WHERE status = 'paid' AND paid_at >= p_month_start), 0)::bigint,
    count(*) FILTER (WHERE status = 'paid'),
    COALESCE(sum(COALESCE(amount_paise, round(amount * 100)::bigint)) FILTER (WHERE status = 'paid'), 0)::bigint
  FROM donations;
$$;

REVOKE ALL ON FUNCTION admin_donation_stats(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_donation_stats(timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_donation_stats(timestamptz) TO service_role;
