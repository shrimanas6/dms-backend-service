/*
  # Add profiles.country for recipient classification

  ## Overview
  Adds an explicit country attribute to the `profiles` table so the Notification
  System can classify each recipient as a Domestic Recipient (India) or an
  International Recipient. The current `profiles` table stores only a bare
  10-digit `phone` with no country code, which is insufficient to determine a
  recipient's location on its own.

  ## Changes

  ### `profiles` - new column
  - `country` (text, nullable) - the explicit country/region value used as the
    primary classification signal. When present and non-empty, it takes
    precedence over the phone-number fallback.

  ## Migration Safety
  The column is nullable and there is NO backfill. Existing rows keep working:
  a NULL `country` simply falls through to the phone-code and bare-10-digit
  classification rules in the Notification System.
*/

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS country text;
