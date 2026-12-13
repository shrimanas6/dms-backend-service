/*
  # Notification Records

  ## Overview
  Adds the `notification_records` table used by the Notification_Service to store
  one row per notification attempt, capturing the recipient classification, the
  per-channel outcome (SMS and email), the transport that actually handled each
  send, and the HTTP status returned to the caller.

  This gives an auditable history of every reminder send: which channels were
  attempted, whether they succeeded, were skipped, or failed, and (for
  diagnostics) a non-secret reason string per channel.

  ## Changes

  ### `notification_records` - new table
  - `id`             (uuid, PK)   - generated identifier
  - `recipient_id`   (uuid, FK)   - references `profiles(id)`, cascades on delete
  - `classification` (text)       - 'domestic' | 'international' (CHECK constrained)
  - `sms_result`     (text)       - 'sent' | 'skipped' | 'failed' (CHECK constrained)
  - `sms_transport`  (text)       - 'fast2sms' | 'twilio' | null
  - `sms_reason`     (text)       - error/skip reason, never contains secrets
  - `email_result`   (text)       - 'sent' | 'skipped' | 'failed' (CHECK constrained)
  - `email_transport`(text)       - 'resend' | 'nodemailer' | null
  - `email_reason`   (text)       - error/skip reason, never contains secrets
  - `http_status`    (int)        - HTTP status returned for the request
  - `created_at`     (timestamptz)- insertion time

  ### Index
  - `notification_records_recipient_idx` on `recipient_id` for per-recipient lookups.

  ## Security
  Rows are written exclusively by the backend via the service role key. Provider
  error reasons stored in `sms_reason` / `email_reason` must not contain secrets.
*/

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS notification_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  classification text NOT NULL CHECK (classification IN ('domestic','international')),
  sms_result text CHECK (sms_result IN ('sent','skipped','failed')),
  sms_transport text,          -- 'fast2sms' | 'twilio' | null
  sms_reason text,             -- error/skip reason, no secrets
  email_result text CHECK (email_result IN ('sent','skipped','failed')),
  email_transport text,        -- 'resend' | 'nodemailer' | null
  email_reason text,
  http_status int NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 2. Index
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS notification_records_recipient_idx
  ON notification_records(recipient_id);
