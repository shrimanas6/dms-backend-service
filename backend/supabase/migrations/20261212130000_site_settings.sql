/*
  # Site settings (temple name)

  ## Overview
  The temple name shown in the website header, footer, home page and browser
  tab was hard-coded. It now lives in a one-row table the temple office edits
  from the admin dashboard.

  ## Changes

  ### `site_settings` - new table, exactly one row
  - `id`             (boolean, always true) - pins the table to a single row
  - `temple_name_en` (text NOT NULL) - shown when the site is in English
  - `temple_name_kn` (text) - shown when the site is in Kannada; NULL falls
    back to the English name
  - `updated_at`, `updated_by` - who last changed it

  Seeded with the names the site used before this migration.

  ## Security
  - RLS on, with one SELECT policy for everyone, signed in or not: the header
    shows on public pages too.
  - anon and authenticated may read only the two names and `updated_at`.
    `updated_by` (an admin's user id) stays private.
  - No write policies. The backend writes with the service role from
    POST /api/admin/settings, after checking admin_users.

  ## Migration safety
  Additive only. Code deployed before this migration never reads the table.

  ## Rollback
      DROP TABLE IF EXISTS site_settings;
*/

CREATE TABLE IF NOT EXISTS site_settings (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  temple_name_en text NOT NULL
                 CHECK (length(btrim(temple_name_en)) BETWEEN 2 AND 80),
  temple_name_kn text
                 CHECK (temple_name_kn IS NULL OR length(btrim(temple_name_kn)) BETWEEN 2 AND 80),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid REFERENCES profiles(id) ON DELETE SET NULL
);

ALTER TABLE site_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can read site settings" ON site_settings;
CREATE POLICY "Anyone can read site settings"
  ON site_settings FOR SELECT
  TO anon, authenticated
  USING (true);

-- Supabase grants every privilege on new public tables to anon and
-- authenticated. Narrow that to reading the public columns.
REVOKE ALL ON site_settings FROM anon, authenticated;
GRANT SELECT (temple_name_en, temple_name_kn, updated_at) ON site_settings TO anon, authenticated;

INSERT INTO site_settings (id, temple_name_en, temple_name_kn)
VALUES (true, 'Sri Ballamanja Temple', 'ಶ್ರೀ ಬಲ್ಲಮಂಜ ದೇವಸ್ಥಾನ')
ON CONFLICT (id) DO NOTHING;
