/*
  # Manual UPI donations without a UTR

  ## Overview
  Devotees no longer type the 12-digit UPI reference (UTR) after paying. They
  tap "I have paid" and the temple office matches the donation to the credit in
  the temple's UPI app or bank statement using the devotee's name, mobile number
  and the amount.

  ## Depends on
  20261209120000_manual_upi_verification.sql

  ## Changes
  - Drops `donations_manual_upi_requires_utr`. A manual UPI row may now have no
    UTR.
  - Adds `donations_utr_format`: a UTR, when present, is still 12 digits. Rows
    submitted before this change keep theirs.
  - `transaction_id` becomes nullable. It was NOT NULL only because the
    Razorpay flow always had an id to put there; new manual rows leave it empty
    instead of storing a placeholder.

  `donations_utr_active_key` (one live claim per UTR) is left in place. It only
  covers rows that have a UTR, so it still protects the older rows and does not
  affect new ones.

  ## Migration safety
  Only relaxes constraints. No data is changed, and every existing row satisfies
  the new CHECK, because the dropped one was stricter.

  ## Rollback
  Re-adding the old constraint fails once any manual row without a UTR exists:

      ALTER TABLE donations DROP CONSTRAINT IF EXISTS donations_utr_format;
      ALTER TABLE donations ADD CONSTRAINT donations_manual_upi_requires_utr
        CHECK (payment_channel <> 'manual_upi' OR (utr_number IS NOT NULL AND utr_number ~ '^[0-9]{12}$'));
      ALTER TABLE donations ALTER COLUMN transaction_id SET NOT NULL;
*/

ALTER TABLE donations DROP CONSTRAINT IF EXISTS donations_manual_upi_requires_utr;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'donations_utr_format') THEN
    ALTER TABLE donations ADD CONSTRAINT donations_utr_format
      CHECK (utr_number IS NULL OR utr_number ~ '^[0-9]{12}$');
  END IF;
END $$;

ALTER TABLE donations ALTER COLUMN transaction_id DROP NOT NULL;
