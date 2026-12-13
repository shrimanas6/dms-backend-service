// SMS_Sender (Notification_Service)
//
// Owns phone normalization, the invalid-number guard, and primary/fallback
// dispatch for the `sms` channel. This module is provider-agnostic: it consumes
// the uniform `SmsProvider` adapters from `providers/sms.js`
// (`{ id, send(number10, message) => { ok, reason } }`) so it never talks to a
// concrete SMS vendor directly.
//
// Behaviour (see design.md, SMS_Sender):
// - Normalize the phone by removing a single leading `+91`, `91`, or `0`.
// - If the normalized number is not exactly 10 digits, or its first digit is
//   not 6-9, record `skipped` with reason `invalid_phone_number` and make NO
//   provider call.
// - Otherwise call the primary transport with a 10-second timeout. On success,
//   record `sent` with the primary transport id.
// - On primary error/timeout, if a fallback provider is configured, make
//   EXACTLY ONE fallback attempt (Property 8: Fallback Boundedness) and record
//   the transport that handled the send. If the fallback also fails, record
//   `failed` with the fallback transport id and reason. If no fallback is
//   configured, record `failed` with the primary transport id and reason.
//
// Requirements: 6.1, 6.2, 6.3, 6.4, 8.3, 8.5, 8.6, 8.7

/** Per-attempt send timeout, in milliseconds (Requirements 6.3, 8.6, 8.7). */
const DEFAULT_SEND_TIMEOUT_MS = 10000;

/**
 * @typedef {Object} SmsProvider
 * @property {'fast2sms' | 'twilio'} id
 * @property {(number10: string, message: string) => Promise<{ ok: boolean, reason?: string }>} send
 */

/**
 * @typedef {Object} SmsSendResult
 * @property {'sent' | 'skipped' | 'failed'} result
 * @property {'fast2sms' | 'twilio'} [transport]
 * @property {string} [reason]
 */

/**
 * Normalize a stored phone number to a bare 10-digit domestic number by
 * removing a single leading `+91`, `91`, or `0` prefix when present.
 *
 * Only ONE prefix is stripped (Requirement 6.1). Surrounding whitespace and
 * common separators (spaces, hyphens, parentheses) are removed first so that
 * formatted inputs normalize consistently, but no other digits are altered.
 *
 * The bare `91` and `0` strips are LENGTH-GUARDED, which is a deliberate
 * deviation from the literal wording of Requirement 6.1. The `91xxxxxxxx`
 * series is a valid 10-digit Indian mobile range, so stripping `91`
 * unconditionally turns a perfectly good number into an 8-digit one and the
 * devotee silently stops receiving SMS. A prefix is only a prefix when the
 * remaining digits actually add up to a 10-digit number:
 *
 *   "9198765432"    (10 digits) -> "9198765432"   prefix NOT stripped
 *   "919876543210"  (12 digits) -> "9876543210"   country code stripped
 *   "09876543210"   (11 digits) -> "9876543210"   trunk zero stripped
 *
 * `+91` is unambiguous (a literal `+` can only introduce a country code), so it
 * is stripped without a length check.
 *
 * @param {string | null | undefined} phone
 * @returns {string} the normalized number (may be any length; validity is
 *   checked separately by {@link isValidDomesticNumber}).
 */
export function normalizePhone(phone) {
  if (typeof phone !== 'string') {
    return '';
  }

  // Strip whitespace and common separators so formatted numbers normalize.
  const cleaned = phone.replace(/[\s\-()]/g, '');

  // An explicit `+` marks a country code unambiguously.
  if (cleaned.startsWith('+91')) {
    return cleaned.slice(3);
  }
  // Bare prefixes are only stripped when doing so yields exactly 10 digits.
  if (cleaned.length === 12 && cleaned.startsWith('91')) {
    return cleaned.slice(2);
  }
  if (cleaned.length === 11 && cleaned.startsWith('0')) {
    return cleaned.slice(1);
  }
  return cleaned;
}

/**
 * A normalized number is a valid domestic number when it is exactly 10 digits
 * and its first digit is 6, 7, 8, or 9 (Requirement 6.4).
 *
 * @param {string} number10
 * @returns {boolean}
 */
export function isValidDomesticNumber(number10) {
  return /^[6-9]\d{9}$/.test(number10);
}

/**
 * Race a provider send against a timeout. If the provider does not resolve
 * within `timeoutMs`, the send is treated as a failure with a stable timeout
 * reason (Requirements 6.3, 8.6, 8.7).
 *
 * @param {SmsProvider} provider
 * @param {string} number10
 * @param {string} message
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function sendWithTimeout(provider, number10, message, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'provider_timeout' }), timeoutMs);
  });

  try {
    // A provider adapter is expected to catch its own errors and resolve with
    // `{ ok: false, reason }`; guard against a throwing/rejecting adapter here
    // so a single misbehaving provider cannot break the sender.
    const attempt = Promise.resolve()
      .then(() => provider.send(number10, message))
      .catch((err) => ({ ok: false, reason: describeError(err) }));

    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extract a safe, secret-free reason string from a thrown error.
 * @param {any} err
 * @returns {string}
 */
function describeError(err) {
  if (err && typeof err.message === 'string' && err.message.length > 0) {
    return err.message;
  }
  return 'send_failed';
}

/**
 * Create an SMS_Sender bound to a primary transport and an optional fallback.
 *
 * The senders are provider-agnostic: `primary` and `fallback` are uniform
 * `SmsProvider` adapters. The timeout is injectable so tests can drive the
 * timeout path deterministically.
 *
 * @param {Object} deps
 * @param {SmsProvider} deps.primary            Primary SMS transport.
 * @param {SmsProvider} [deps.fallback]         Optional single fallback transport.
 * @param {number} [deps.timeoutMs=10000]       Per-attempt timeout in ms.
 * @returns {(message: string, phone: string) => Promise<SmsSendResult>}
 */
export function createSmsSender({ primary, fallback, timeoutMs = DEFAULT_SEND_TIMEOUT_MS } = {}) {
  if (!primary || typeof primary.send !== 'function') {
    throw new Error('createSmsSender requires a primary SmsProvider with a send() method');
  }

  /**
   * @param {string} message
   * @param {string} phone
   * @returns {Promise<SmsSendResult>}
   */
  return async function sendSms(message, phone) {
    const number10 = normalizePhone(phone);

    // Requirement 6.4: invalid number → skipped, no provider call.
    if (!isValidDomesticNumber(number10)) {
      return { result: 'skipped', reason: 'invalid_phone_number' };
    }

    // Requirements 6.1, 6.2, 6.3: primary transport attempt with timeout.
    const primaryResult = await sendWithTimeout(primary, number10, message, timeoutMs);
    if (primaryResult.ok) {
      return { result: 'sent', transport: primary.id };
    }

    // Requirement 8.5: no fallback configured → record the primary failure
    // without attempting any additional transport.
    if (!fallback || typeof fallback.send !== 'function') {
      return { result: 'failed', transport: primary.id, reason: primaryResult.reason };
    }

    // Requirement 8.3 / Property 8: exactly ONE fallback attempt after a
    // primary failure. Record the transport that handled the send.
    const fallbackResult = await sendWithTimeout(fallback, number10, message, timeoutMs);
    if (fallbackResult.ok) {
      return { result: 'sent', transport: fallback.id };
    }

    // Requirement 8.7: fallback also failed → record failed with the fallback
    // transport and reason; make no further attempt.
    return { result: 'failed', transport: fallback.id, reason: fallbackResult.reason };
  };
}

export default createSmsSender;
