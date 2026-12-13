// Config_Loader (Notification_Service)
//
// Loads and validates notification provider configuration at process start.
// Returns a ProviderConfig describing which channels are enabled, whether a
// fallback transport is configured per channel, and a list of human-readable
// warnings.
//
// Secret-safety rule: warnings reference environment-variable names and
// provider identifiers ONLY. No secret value (API keys, tokens, passwords) is
// ever included in a warning string or logged here.
//
// Requirements: 10.1, 10.2, 10.3, 10.4, 10.5

/** Supported primary SMS provider identifiers. */
const SUPPORTED_SMS_PROVIDERS = new Set(['fast2sms', 'twilio']);

/** Supported primary email provider identifiers. */
const SUPPORTED_EMAIL_PROVIDERS = new Set(['resend', 'nodemailer']);

/** Default provider ids when the selection env var is absent. */
const DEFAULT_SMS_PROVIDER = 'fast2sms';
const DEFAULT_EMAIL_PROVIDER = 'resend';

/**
 * @typedef {Object} ProviderConfig
 * @property {string} smsProviderId
 * @property {string} emailProviderId
 * @property {boolean} smsEnabled
 * @property {boolean} emailEnabled
 * @property {boolean} smsFallbackConfigured
 * @property {boolean} emailFallbackConfigured
 * @property {string[]} warnings
 */

/**
 * Returns true when a value is present and non-empty after trimming.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPresent(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Load and validate provider configuration.
 *
 * @param {Record<string, string | undefined>} [env=process.env]
 * @returns {ProviderConfig}
 */
export function loadProviderConfig(env = process.env) {
  const warnings = [];

  // Requirement 10.1: read provider ids and keys from the environment.
  const rawSmsProvider = isPresent(env.NOTIFY_SMS_PROVIDER)
    ? env.NOTIFY_SMS_PROVIDER.trim()
    : DEFAULT_SMS_PROVIDER;
  const rawEmailProvider = isPresent(env.NOTIFY_EMAIL_PROVIDER)
    ? env.NOTIFY_EMAIL_PROVIDER.trim()
    : DEFAULT_EMAIL_PROVIDER;

  const smsProviderId = rawSmsProvider.toLowerCase();
  const emailProviderId = rawEmailProvider.toLowerCase();

  // Fallback availability is derived from the existing Twilio / SMTP env vars.
  const smsFallbackConfigured =
    isPresent(env.TWILIO_SID) &&
    isPresent(env.TWILIO_AUTH_TOKEN) &&
    isPresent(env.TWILIO_PHONE);
  const emailFallbackConfigured =
    isPresent(env.SMTP_HOST) &&
    isPresent(env.SMTP_PORT) &&
    isPresent(env.SMTP_USER) &&
    isPresent(env.SMTP_PASS);

  // ---- SMS provider validation --------------------------------------------
  let smsEnabled;
  if (!SUPPORTED_SMS_PROVIDERS.has(smsProviderId)) {
    // Requirement 10.5: unrecognized provider id disables the channel.
    warnings.push(
      `Unrecognized SMS provider id "${smsProviderId}" (NOTIFY_SMS_PROVIDER); SMS channel disabled`
    );
    smsEnabled = false;
  } else if (smsProviderId === 'fast2sms' && !isPresent(env.FAST2SMS_API_KEY)) {
    // Requirement 10.2: missing Fast2SMS key disables the SMS channel.
    warnings.push(
      'Missing FAST2SMS_API_KEY for SMS provider "fast2sms"; SMS channel disabled'
    );
    smsEnabled = false;
  } else if (smsProviderId === 'twilio' && !smsFallbackConfigured) {
    // Twilio selected as primary but its credentials are incomplete.
    warnings.push(
      'Incomplete Twilio configuration (TWILIO_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE) for SMS provider "twilio"; SMS channel disabled'
    );
    smsEnabled = false;
  } else {
    smsEnabled = true;
  }

  // ---- Email provider validation ------------------------------------------
  let emailEnabled;
  if (!SUPPORTED_EMAIL_PROVIDERS.has(emailProviderId)) {
    // Requirement 10.5: unrecognized provider id disables the channel.
    warnings.push(
      `Unrecognized email provider id "${emailProviderId}" (NOTIFY_EMAIL_PROVIDER); email channel disabled`
    );
    emailEnabled = false;
  } else if (emailProviderId === 'resend') {
    // Requirement 10.3: missing Resend key or sender address disables email,
    // naming each missing setting by its environment-variable name.
    const missing = [];
    if (!isPresent(env.RESEND_API_KEY)) missing.push('RESEND_API_KEY');
    if (!isPresent(env.RESEND_FROM)) missing.push('RESEND_FROM');
    if (missing.length > 0) {
      warnings.push(
        `Missing ${missing.join(', ')} for email provider "resend"; email channel disabled`
      );
      emailEnabled = false;
    } else {
      emailEnabled = true;
    }
  } else if (emailProviderId === 'nodemailer' && !emailFallbackConfigured) {
    // Nodemailer selected as primary but its SMTP settings are incomplete.
    warnings.push(
      'Incomplete SMTP configuration (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS) for email provider "nodemailer"; email channel disabled'
    );
    emailEnabled = false;
  } else {
    emailEnabled = true;
  }

  return {
    smsProviderId,
    emailProviderId,
    smsEnabled,
    emailEnabled,
    smsFallbackConfigured,
    emailFallbackConfigured,
    warnings,
  };
}

export default loadProviderConfig;
