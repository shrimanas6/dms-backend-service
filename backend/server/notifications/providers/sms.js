// SMS provider adapters behind a uniform SmsProvider interface.
//
// interface SmsProvider {
//   id: 'fast2sms' | 'twilio';
//   send(number10: string, message: string): Promise<{ ok: boolean, reason?: string }>;
// }
//
// Each factory takes its dependencies/config as parameters so it can be
// exercised in tests with mocked clients. Reasons returned to callers never
// contain secrets (API keys, auth tokens): only provider-supplied status text
// or generic error messages are surfaced.

import axios from 'axios';

const FAST2SMS_ENDPOINT = 'https://www.fast2sms.com/dev/bulkV2';
const SEND_TIMEOUT_MS = 10000;

/**
 * Fast2SMS_Provider - primary domestic SMS transport.
 *
 * Posts to the Fast2SMS bulk endpoint with the API key in the `authorization`
 * header. The payload carries the message text, a route, and a comma-separated
 * `numbers` field of bare 10-digit numbers. A non-success response body is
 * mapped to `{ ok: false, reason }`; success maps to `{ ok: true }`.
 *
 * @param {object} config
 * @param {string} config.apiKey        Fast2SMS API key (sent as `authorization` header).
 * @param {string} [config.route='q']   Fast2SMS route (defaults to the transactional 'q' route).
 * @param {import('axios').AxiosStatic} [config.client=axios]  Injectable axios instance for testing.
 * @returns {{ id: 'fast2sms', send: (number10: string, message: string) => Promise<{ ok: boolean, reason?: string }> }}
 */
export function createFast2SmsProvider({ apiKey, route = 'q', client = axios } = {}) {
    return {
        id: 'fast2sms',
        async send(number10, message) {
            const payload = {
                message,
                route,
                numbers: number10,
            };

            try {
                const response = await client.post(FAST2SMS_ENDPOINT, payload, {
                    headers: { authorization: apiKey },
                    timeout: SEND_TIMEOUT_MS,
                });

                const body = response?.data;

                // Fast2SMS signals success with a truthy `return` field in the
                // response body. Anything else is treated as a failure.
                if (body && body.return === true) {
                    return { ok: true };
                }

                return { ok: false, reason: describeFast2SmsFailure(body) };
            } catch (err) {
                return { ok: false, reason: describeError(err) };
            }
        },
    };
}

/**
 * Twilio_Provider - SMS fallback transport wrapping the existing Twilio client.
 *
 * @param {object} config
 * @param {{ messages: { create: (opts: object) => Promise<any> } }} config.twilioClient  Twilio client.
 * @param {string} config.from   Sender phone number (e.g. TWILIO_PHONE).
 * @returns {{ id: 'twilio', send: (number10: string, message: string) => Promise<{ ok: boolean, reason?: string }> }}
 */
export function createTwilioProvider({ twilioClient, from } = {}) {
    return {
        id: 'twilio',
        async send(number10, message) {
            try {
                await twilioClient.messages.create({
                    body: message,
                    from,
                    to: `+91${number10}`,
                });
                return { ok: true };
            } catch (err) {
                return { ok: false, reason: describeError(err) };
            }
        },
    };
}

/**
 * Build a safe, secret-free reason string from a Fast2SMS response body.
 * @param {any} body
 * @returns {string}
 */
function describeFast2SmsFailure(body) {
    if (!body) {
        return 'fast2sms_empty_response';
    }
    if (typeof body.message === 'string' && body.message.length > 0) {
        return body.message;
    }
    if (Array.isArray(body.message) && body.message.length > 0) {
        return body.message.join('; ');
    }
    if (body.status_code !== undefined) {
        return `fast2sms_status_${body.status_code}`;
    }
    return 'fast2sms_send_failed';
}

/**
 * Extract a safe error reason from a thrown error without leaking secrets.
 * We deliberately avoid serialising request config/headers (which carry the
 * API key or auth token) and only surface provider-supplied status text.
 * @param {any} err
 * @returns {string}
 */
function describeError(err) {
    // Timeout / network-level errors expose a stable code.
    if (err?.code) {
        return String(err.code);
    }
    // HTTP error responses: prefer a provider message, else the status.
    const data = err?.response?.data;
    if (data) {
        if (typeof data.message === 'string' && data.message.length > 0) {
            return data.message;
        }
        if (Array.isArray(data.message) && data.message.length > 0) {
            return data.message.join('; ');
        }
    }
    if (err?.response?.status !== undefined) {
        return `http_${err.response.status}`;
    }
    if (typeof err?.message === 'string' && err.message.length > 0) {
        return err.message;
    }
    return 'send_failed';
}
