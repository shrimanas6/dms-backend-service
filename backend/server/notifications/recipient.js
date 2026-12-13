// Recipient loader (Notification_Service)
//
// Loads a RecipientContext for a given Recipient_Id by reading the recipient's
// profile (name, email, phone, country) and notification preferences
// (notifications_enabled, sms_enabled) using the service-role Supabase client.
//
// The service-role client bypasses RLS, consistent with how the backend writes
// donations and reads other server-only data. The loader is exposed as a
// factory so the Supabase client can be injected for testability.
//
// Requirements: 4.1, 4.2, 4.3, 4.4

/**
 * @typedef {Object} RecipientContext
 * @property {string} recipientId
 * @property {string} name
 * @property {string | null} email
 * @property {string | null} phone
 * @property {string | null} country
 * @property {boolean} notificationsEnabled
 * @property {boolean} smsEnabled
 */

/**
 * Normalize a DB text value to a trimmed non-empty string or null.
 * @param {unknown} value
 * @returns {string | null}
 */
function toNullableString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Create a recipient loader bound to a service-role Supabase client.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin
 *   The service-role Supabase client (bypasses RLS).
 * @returns {(recipientId: string) => Promise<RecipientContext | null>}
 *   A loader that resolves the RecipientContext, or null when the profile is
 *   not found.
 */
export function createRecipientLoader(supabaseAdmin) {
  if (!supabaseAdmin) {
    throw new Error('createRecipientLoader requires a Supabase client');
  }

  /**
   * Load the RecipientContext for the given Recipient_Id.
   *
   * Reads name, email, phone, country from `profiles` (by id) and
   * notifications_enabled, sms_enabled from `user_settings` (by user_id).
   * Returns null when no profile row exists for the recipient.
   *
   * @param {string} recipientId - The Recipient_Id (auth.users.id / profiles.id).
   * @returns {Promise<RecipientContext | null>}
   */
  return async function loadRecipient(recipientId) {
    if (!recipientId) return null;

    // Profile is the source of identity and contact details. If it is missing,
    // there is no recipient to notify.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, name, email, phone, country')
      .eq('id', recipientId)
      .maybeSingle();

    if (profileError) {
      throw new Error(`Failed to load profile: ${profileError.message}`);
    }

    if (!profile) {
      return null;
    }

    // Preferences live in user_settings (one-to-one with profiles). A recipient
    // may not have a settings row yet; fall back to the DB defaults
    // (notifications_enabled=true, sms_enabled=false) in that case.
    const { data: settings, error: settingsError } = await supabaseAdmin
      .from('user_settings')
      .select('notifications_enabled, sms_enabled')
      .eq('user_id', recipientId)
      .maybeSingle();

    if (settingsError) {
      throw new Error(`Failed to load user settings: ${settingsError.message}`);
    }

    // Default to the schema defaults when the row or a column is absent/null.
    const notificationsEnabled =
      typeof settings?.notifications_enabled === 'boolean'
        ? settings.notifications_enabled
        : true;
    const smsEnabled =
      typeof settings?.sms_enabled === 'boolean' ? settings.sms_enabled : false;

    return {
      recipientId,
      name: toNullableString(profile.name) ?? '',
      email: toNullableString(profile.email),
      phone: toNullableString(profile.phone),
      country: toNullableString(profile.country),
      notificationsEnabled,
      smsEnabled,
    };
  };
}

export default createRecipientLoader;
