// Email provider adapters for the Notification_Service.
//
// Each factory returns an object implementing the uniform EmailProvider interface:
//
//   {
//     id: 'resend' | 'nodemailer',
//     send({ to, subject, text, html }) => Promise<{ ok: boolean, reason?: string }>
//   }
//
// Dependencies/config are passed in as parameters so the adapters can be
// exercised with mocks in tests. Failure reasons are kept generic and never
// include API keys or other secret values.

import { Resend } from 'resend';

/**
 * Normalize an arbitrary thrown/returned error into a safe, human-readable
 * reason string that never contains secret values.
 *
 * @param {unknown} err
 * @returns {string}
 */
function toReason(err) {
    if (err == null) {
        return 'unknown_error';
    }
    if (typeof err === 'string') {
        return err;
    }
    if (typeof err === 'object' && 'message' in err && err.message) {
        return String(err.message);
    }
    return String(err);
}

/**
 * Create a Resend-backed EmailProvider (primary email transport).
 *
 * A send is considered successful when Resend returns a payload containing an
 * `id`. Any thrown error, a returned `error`, or a missing `id` maps to
 * `{ ok: false, reason }`.
 *
 * @param {object} config
 * @param {string} config.apiKey            Resend API key (secret; never logged).
 * @param {string} config.from              Configured Resend sender address.
 * @param {object} [config.client]          Optional pre-built Resend client (for tests).
 * @returns {{ id: 'resend', send: (msg: { to: string, subject: string, text?: string, html?: string }) => Promise<{ ok: boolean, reason?: string }> }}
 */
export function createResendProvider({ apiKey, from, client } = {}) {
    const resend = client || new Resend(apiKey);

    return {
        id: 'resend',
        async send({ to, subject, text, html, attachments }) {
            try {
                const response = await resend.emails.send({
                    from,
                    to,
                    subject,
                    text,
                    html,
                    ...(attachments ? { attachments } : {}),
                });

                // The resend SDK returns { data, error } in recent versions and
                // may return the payload directly in others. Support both shapes.
                const error = response && response.error;
                if (error) {
                    return { ok: false, reason: toReason(error) };
                }

                const data = response && 'data' in response ? response.data : response;
                const id = data && data.id;
                if (id) {
                    return { ok: true };
                }

                return { ok: false, reason: 'no_id_returned' };
            } catch (err) {
                return { ok: false, reason: toReason(err) };
            }
        },
    };
}

/**
 * Create a Nodemailer-backed EmailProvider (email fallback transport).
 *
 * Wraps the existing SMTP `transporter.sendMail(...)`. A resolved call maps to
 * `{ ok: true }`; a thrown error maps to `{ ok: false, reason }`.
 *
 * @param {object} config
 * @param {object} config.transporter       A configured Nodemailer transporter.
 * @param {string} config.from              Sender address used for the `from` field.
 * @returns {{ id: 'nodemailer', send: (msg: { to: string, subject: string, text?: string, html?: string }) => Promise<{ ok: boolean, reason?: string }> }}
 */
export function createNodemailerProvider({ transporter, from } = {}) {
    return {
        id: 'nodemailer',
        async send({ to, subject, text, html, attachments }) {
            try {
                await transporter.sendMail({
                    from,
                    to,
                    subject,
                    text,
                    html,
                    ...(attachments ? { attachments } : {}),
                });
                return { ok: true };
            } catch (err) {
                return { ok: false, reason: toReason(err) };
            }
        },
    };
}
