// Email_Sender (Notification_Service)
//
// Owns email address / content validation and primary + fallback dispatch for
// the `email` channel. Given a message and a pair of EmailProvider adapters
// (from ./providers/email.js), it:
//
//   1. Validates the recipient address; skips with `invalid_email_address` and
//      makes no provider call when `to` is absent or malformed.
//   2. Validates the content; skips with `invalid_email_content` and makes no
//      provider call when `subject` is empty or neither `text` nor `html` is
//      present. (Address is checked before content.)
//   3. Otherwise calls the primary transport with a 10-second timeout. On
//      success -> `sent`. On error/timeout, if a fallback is configured it makes
//      EXACTLY ONE fallback attempt, recording the transport that handled the
//      send. With no fallback it records `failed` with the primary error reason.
//
// Design-for-testability: the primary provider, optional fallback provider, and
// the timeout are injected. Providers implement the uniform EmailProvider
// interface: `{ id, send({ to, subject, text, html }) => Promise<{ ok, reason? }> }`.
//
// Secret-safety rule: `reason` strings come from the provider adapters, which
// already sanitize errors; this module never introduces secret values.
//
// Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 8.4, 8.5, 8.6, 8.7

/** Default per-attempt provider timeout, in milliseconds (Requirements 7.3, 8.6, 8.7). */
export const DEFAULT_EMAIL_TIMEOUT_MS = 10000;

/**
 * Reasonable email-format validation regex.
 *
 * Requires a non-empty local part, an `@`, a domain with at least one dot, and
 * no whitespace. Deliberately pragmatic rather than fully RFC 5322 compliant.
 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @typedef {Object} EmailSendResult
 * @property {'sent' | 'skipped' | 'failed'} result
 * @property {('resend' | 'nodemailer')} [transport] - The transport that handled the send.
 * @property {string} [reason] - e.g. 'invalid_email_address', 'invalid_email_content', provider error text.
 */

/**
 * @typedef {Object} EmailProvider
 * @property {'resend' | 'nodemailer'} id
 * @property {(msg: { to: string, subject: string, text?: string, html?: string }) => Promise<{ ok: boolean, reason?: string }>} send
 */

/**
 * Returns true when `value` is a non-empty string after trimming.
 * @param {unknown} value
 * @returns {boolean}
 */
function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Returns true when `to` is present and matches a valid email address format.
 * @param {unknown} to
 * @returns {boolean}
 */
function isValidEmailAddress(to) {
    return typeof to === 'string' && EMAIL_REGEX.test(to.trim());
}

/**
 * Race a provider `send` against a timeout. Resolves to the provider's
 * `{ ok, reason? }` result, or `{ ok: false, reason: 'timeout' }` when the
 * timeout elapses first. Never rejects: a thrown provider error is mapped to
 * `{ ok: false, reason }`.
 *
 * @param {EmailProvider} provider
 * @param {{ to: string, subject: string, text?: string, html?: string }} msg
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
function sendWithTimeout(provider, msg, timeoutMs) {
    return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ ok: false, reason: 'timeout' });
        }, timeoutMs);

        Promise.resolve()
            .then(() => provider.send(msg))
            .then(
                (result) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(
                        result && result.ok
                            ? { ok: true }
                            : { ok: false, reason: (result && result.reason) || 'provider_error' }
                    );
                },
                (err) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    const reason =
                        err && err.message ? String(err.message) : String(err ?? 'unknown_error');
                    resolve({ ok: false, reason });
                }
            );
    });
}

/**
 * Send an email through the primary transport, falling back to a single
 * configured fallback attempt on failure.
 *
 * @param {{ to?: string, subject?: string, text?: string, html?: string }} msg
 * @param {object} options
 * @param {EmailProvider} options.primary          Primary email transport (e.g. Resend).
 * @param {EmailProvider} [options.fallback]       Optional single fallback transport (e.g. Nodemailer).
 * @param {number} [options.timeoutMs]             Per-attempt timeout (defaults to 10s).
 * @returns {Promise<EmailSendResult>}
 */
export async function sendEmail(msg = {}, { primary, fallback, timeoutMs = DEFAULT_EMAIL_TIMEOUT_MS } = {}) {
    const { to, subject, text, html, attachments } = msg;

    // Requirement 7.4: validate address first; no provider call when invalid.
    if (!isValidEmailAddress(to)) {
        return { result: 'skipped', reason: 'invalid_email_address' };
    }

    // Requirement 7.5: subject required AND at least one of text/html present.
    if (!isNonEmptyString(subject) || (!isNonEmptyString(text) && !isNonEmptyString(html))) {
        return { result: 'skipped', reason: 'invalid_email_content' };
    }

    // Attachments ({ filename, content: Buffer }) are passed through only when
    // present. Resend and Nodemailer both accept that shape.
    const payload = {
        to, subject, text, html,
        ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
    };

    // Requirement 7.1/7.2/7.3, 8.6: primary attempt with a 10s timeout.
    const primaryResult = await sendWithTimeout(primary, payload, timeoutMs);
    if (primaryResult.ok) {
        return { result: 'sent', transport: primary.id };
    }

    // Requirement 8.5: no fallback configured -> record failure on the primary.
    if (!fallback) {
        return { result: 'failed', transport: primary.id, reason: primaryResult.reason };
    }

    // Requirement 8.4: exactly one fallback attempt (Property 8), also 10s-bounded.
    const fallbackResult = await sendWithTimeout(fallback, payload, timeoutMs);
    if (fallbackResult.ok) {
        // Requirement 8.6: fallback succeeded -> record the handling transport.
        return { result: 'sent', transport: fallback.id };
    }

    // Requirement 8.7: fallback failed -> record failure and make no further attempt.
    return { result: 'failed', transport: fallback.id, reason: fallbackResult.reason };
}

export default sendEmail;
