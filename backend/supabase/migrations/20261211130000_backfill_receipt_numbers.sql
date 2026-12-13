/*
  # Backfill receipt numbers

  ## Overview
  Manual UPI donations verified before 20261211120000_donation_receipts.sql was
  applied have status 'paid' but no receipt number, so the History page cannot
  offer them a receipt. This gives each one a number, in the order they were
  verified.

  ## How
  A no-op UPDATE (paid_at = paid_at) on each row, oldest verification first.
  The donations_assign_receipt_number trigger then assigns the next number for
  that row's financial year, exactly as it does for a new verification.

  ## Migration safety
  Only touches rows that are manual UPI, paid, and have no receipt number. No
  value other than receipt_number changes. Running it again does nothing.
  No emails are sent; devotees can download the receipt from History.
*/

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id
    FROM donations
    WHERE payment_channel = 'manual_upi'
      AND status = 'paid'
      AND receipt_number IS NULL
    ORDER BY paid_at NULLS LAST, created_at, id
  LOOP
    UPDATE donations SET paid_at = paid_at WHERE id = r.id;
  END LOOP;
END $$;
