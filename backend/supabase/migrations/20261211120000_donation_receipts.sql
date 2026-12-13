/*
  # Donation receipt numbers

  ## Overview
  When the temple office verifies a manual UPI donation, the devotee is emailed a
  receipt. Each receipt carries a number that is unique and runs in sequence
  within an Indian financial year (April to March), for example:

      SBT/2026-27/00001

  ## Depends on
  20261209120000_manual_upi_verification.sql (payment_channel, status 'rejected').

  ## Changes

  ### `donations` - new column
  - `receipt_number` (text, unique) - set once, the first time a manual UPI
    donation becomes 'paid'. It is never changed or cleared afterwards:
      - paid -> rejected (verified by mistake) keeps the number, so the receipt
        book shows it as issued and then cancelled rather than leaving a gap;
      - rejected -> paid again reuses the same number.

  ### `receipt_counters` - new table
  One row per financial year holding the last number issued.

  ### `assign_receipt_number()` - trigger on donations
  Assigns the number inside the same UPDATE that marks the row paid, so:
    - two admins verifying at the same moment cannot get the same number (the
      counter row is locked by the upsert until the transaction ends);
    - a verify that fails (for example `utr_in_use`) rolls the counter back,
      leaving no gap.

  ## Security
  `receipt_counters` has RLS on and no policies: only the service role (the
  backend) and the trigger can touch it. Devotees still only SELECT their own
  donation rows, which now include their receipt number.

  ## Migration safety
  Additive only. Existing rows, including legacy Razorpay rows, get no number.
*/

ALTER TABLE donations ADD COLUMN IF NOT EXISTS receipt_number text;

CREATE UNIQUE INDEX IF NOT EXISTS donations_receipt_number_key
  ON donations(receipt_number)
  WHERE receipt_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS receipt_counters (
  financial_year text PRIMARY KEY,           -- e.g. '2026-27'
  last_number    integer NOT NULL CHECK (last_number > 0)
);

ALTER TABLE receipt_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON receipt_counters FROM anon, authenticated;

CREATE OR REPLACE FUNCTION assign_receipt_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_local  timestamp;
  v_year   integer;
  v_fy     text;
  v_number integer;
BEGIN
  -- Once issued, a receipt number never changes or disappears.
  IF OLD.receipt_number IS NOT NULL THEN
    NEW.receipt_number := OLD.receipt_number;
    RETURN NEW;
  END IF;

  IF NEW.status = 'paid' AND NEW.payment_channel = 'manual_upi' AND NEW.receipt_number IS NULL THEN
    -- Financial year in India time: April 2026 to March 2027 is '2026-27'.
    v_local := COALESCE(NEW.paid_at, now()) AT TIME ZONE 'Asia/Kolkata';
    v_year  := extract(year FROM v_local)::integer;
    IF extract(month FROM v_local) < 4 THEN
      v_year := v_year - 1;
    END IF;
    v_fy := v_year::text || '-' || lpad(((v_year + 1) % 100)::text, 2, '0');

    INSERT INTO receipt_counters AS c (financial_year, last_number)
    VALUES (v_fy, 1)
    ON CONFLICT (financial_year) DO UPDATE SET last_number = c.last_number + 1
    RETURNING c.last_number INTO v_number;

    NEW.receipt_number := 'SBT/' || v_fy || '/' || lpad(v_number::text, 5, '0');
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION assign_receipt_number() FROM PUBLIC;
REVOKE ALL ON FUNCTION assign_receipt_number() FROM anon, authenticated;

DROP TRIGGER IF EXISTS donations_assign_receipt_number ON donations;
CREATE TRIGGER donations_assign_receipt_number
  BEFORE UPDATE ON donations
  FOR EACH ROW
  EXECUTE FUNCTION assign_receipt_number();
