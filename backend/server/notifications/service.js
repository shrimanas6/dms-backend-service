// Notification_Service orchestrator.
//
// Composes the notification pipeline for a single Recipient_Id:
//
//   1. Load the RecipientContext (identity comes STRICTLY from recipientId;
//      any body-supplied identity is ignored at the route layer -- Req 9.5).
//   2. Compute per-channel deliverability from the recipient's contact details,
//      notification preferences, the recipient classification, and the loaded
//      provider config (a channel disabled in config is never deliverable).
//   3. Short-circuit: when notifications_enabled is false, every channel result
//      is `skipped`, no sender/provider is invoked, and the request maps to
//      422 no_deliverable_channel (Req 4.1, Req 5.3 semantics).
//   4. Classify (domestic / international).
//   5. Route to the selected channels (Channel_Router).
//   6. Invoke the corresponding sender for each selected channel; excluded
//      channels are recorded `skipped` with an appropriate reason.
//   7. Aggregate the per-channel results into SmsSendResult / EmailSendResult.
//   8. Map the HTTP status: 200 if at least one channel is `sent`; 422 when no
//      channel was deliverable (nothing attempted); 502 when at least one
//      channel was attempted and every attempted channel is `failed`.
//   9. Persist the Notification_Record.
//
// The service is a factory that accepts its collaborators as injected
// dependencies (loader, record writer, senders, provider config, and an
// optional message builder), keeping it fully testable without real providers.
//
// Requirements: 2.5, 2.6, 3.3, 3.4, 3.5, 4.1, 5.1, 5.2, 5.3, 5.4, 5.5, 9.5

import { classifyRecipient } from './classify.js';
import { routeChannels } from './route.js';
import { normalizePhone, isValidDomesticNumber } from './sms-sender.js';

/**
 * Pragmatic email-format check, matching the Email_Sender's validation so the
 * deliverability computation and the sender agree on what "valid email" means.
 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @typedef {import('./sms-sender.js').SmsSendResult} SmsSendResult
 * @typedef {import('./email-sender.js').EmailSendResult} EmailSendResult
 * @typedef {import('./recipient.js').RecipientContext} RecipientContext
 * @typedef {import('./config.js').ProviderConfig} ProviderConfig
 */

/**
 * @typedef {Object} NotificationResult
 * @property {200 | 422 | 502} httpStatus
 * @property {object} body                 Response body the route returns verbatim.
 * @property {'domestic' | 'international'} [classification]
 * @property {SmsSendResult} sms           Aggregated SMS Channel_Result.
 * @property {EmailSendResult} email       Aggregated email Channel_Result.
 * @property {string} [recordId]           notification_records id when persisted.
 */

/**
 * Returns true when `value` is a non-empty string after trimming.
 * @param {unknown} value
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Returns true when `to` is present and matches a valid email address format.
 * @param {unknown} to
 */
function isValidEmailAddress(to) {
  return typeof to === 'string' && EMAIL_REGEX.test(to.trim());
}

/**
 * Default reminder message builder, adapted from the existing
 * `POST /api/send-reminder` templates in `backend/server/index.js`. Produces
 * the SMS text and the email subject/text/html for a recipient.
 *
 * Callers can override this by passing a `buildMessage` dependency to the
 * factory (e.g. to localize or template differently).
 *
 * @param {RecipientContext} recipient
 * @param {{ frontendUrl?: string }} [opts]
 * @returns {{ sms: string, email: { subject: string, text: string, html: string } }}
 */
export function buildReminderMessage(recipient, { frontendUrl } = {}) {
  const name = isNonEmptyString(recipient?.name) ? recipient.name.trim() : 'Devotee';
  const dashboardUrl = `${frontendUrl || 'http://localhost:5173'}/dashboard`;
  const to = recipient?.email ?? null;

  const smsText =
    `Namaste ${name}, it has been a month since your last donation to the Temple. ` +
    `Your support means a lot. Donate here: ${dashboardUrl}`;

  const emailText =
    `Namaste ${name},\n\n` +
    `It has been a month since your last donation. Your contribution helps us ` +
    `maintain the temple and serve the community.\n\n` +
    `Visit your dashboard to make a donation: ${dashboardUrl}\n\n` +
    `Blessings,\nTemple Management`;

  const emailHtml =
    `<div style="font-family: sans-serif; padding: 20px; border: 1px solid #ffedd5; border-radius: 10px;">` +
    `<h2 style="color: #ea580c;">Namaste ${name},</h2>` +
    `<p>It has been <b>a month</b> since your last donation.</p>` +
    `<p>Your contribution helps us maintain the temple and serve the community.</p>` +
    `<a href="${dashboardUrl}" style="display: inline-block; background: #ea580c; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px; font-weight: bold;">Donate Now</a>` +
    `</div>`;

  return {
    sms: smsText,
    email: {
      // `to` is part of the message: Email_Sender validates msg.to before it
      // calls a provider, so omitting it here silently skips every email.
      to,
      subject: 'Monthly Donation Reminder',
      text: emailText,
      html: emailHtml,
    },
  };
}

/**
 * Message builder for the self-service "send me a test" actions in Settings.
 * Deliberately runs through the same pipeline (same classification, same
 * routing, same transports) as a real reminder, so what the devotee sees in a
 * test is exactly what the monthly reminder will do.
 *
 * @param {RecipientContext} recipient
 * @returns {{ sms: string, email: { to: string | null, subject: string, text: string, html: string } }}
 */
export function buildTestMessage(recipient) {
  const name = isNonEmptyString(recipient?.name) ? recipient.name.trim() : 'Devotee';

  const emailText =
    `Namaste ${name},\n\n` +
    `This is a test notification from the Temple Management app. ` +
    `If you are reading this, your reminder settings are working.\n\n` +
    `Blessings,\nTemple Management`;

  const emailHtml =
    `<div style="font-family: sans-serif; padding: 20px; border: 1px solid #ffedd5; border-radius: 10px;">` +
    `<h2 style="color: #ea580c;">Namaste ${name},</h2>` +
    `<p>This is a <b>test notification</b> from the Temple Management app.</p>` +
    `<p>If you are reading this, your reminder settings are working.</p>` +
    `<p style="margin-top: 20px; color: #666;">Blessings,<br>Temple Management</p>` +
    `</div>`;

  return {
    sms: `Namaste ${name}, this is a test SMS from the Temple Management app. Your reminder settings are working.`,
    email: {
      to: recipient?.email ?? null,
      subject: 'Temple Management - Test Notification',
      text: emailText,
      html: emailHtml,
    },
  };
}

/**
 * Compute per-channel deliverability for a classified recipient, honoring the
 * recipient's preferences, contact details, and the provider config.
 *
 * - emailDeliverable: notifications_enabled AND a valid email address AND the
 *   email channel is enabled in config (Req 4.4).
 * - smsDeliverable: classification is `domestic` AND notifications_enabled AND
 *   sms_enabled AND the stored phone normalizes to a valid 10-digit domestic
 *   number AND the SMS channel is enabled in config (Req 4.3).
 *
 * @param {RecipientContext} recipient
 * @param {'domestic' | 'international'} classification
 * @param {ProviderConfig} config
 * @returns {{ smsDeliverable: boolean, emailDeliverable: boolean }}
 */
function computeDeliverability(recipient, classification, config) {
  const notificationsEnabled = recipient.notificationsEnabled === true;
  const smsEnabledInConfig = config?.smsEnabled === true;
  const emailEnabledInConfig = config?.emailEnabled === true;

  const emailDeliverable =
    notificationsEnabled && emailEnabledInConfig && isValidEmailAddress(recipient.email);

  const phoneValid = isValidDomesticNumber(normalizePhone(recipient.phone));
  const smsDeliverable =
    classification === 'domestic' &&
    notificationsEnabled &&
    recipient.smsEnabled === true &&
    smsEnabledInConfig &&
    phoneValid;

  return { smsDeliverable, emailDeliverable };
}

/**
 * Build a `skipped` SMS result with a reason appropriate to why the SMS channel
 * was not deliverable, so the reason recorded is meaningful.
 *
 * @param {RecipientContext} recipient
 * @param {'domestic' | 'international'} classification
 * @param {ProviderConfig} config
 * @returns {SmsSendResult}
 */
function skippedSmsResult(recipient, classification, config) {
  if (classification === 'international') {
    return { result: 'skipped', reason: 'international_recipient' };
  }
  if (recipient.notificationsEnabled !== true) {
    return { result: 'skipped', reason: 'notifications_disabled' };
  }
  if (recipient.smsEnabled !== true) {
    return { result: 'skipped', reason: 'sms_disabled' };
  }
  if (config?.smsEnabled !== true) {
    return { result: 'skipped', reason: 'sms_provider_disabled' };
  }
  if (!isValidDomesticNumber(normalizePhone(recipient.phone))) {
    return { result: 'skipped', reason: 'invalid_phone_number' };
  }
  return { result: 'skipped' };
}

/**
 * Build a `skipped` email result with a reason appropriate to why the email
 * channel was not deliverable.
 *
 * @param {RecipientContext} recipient
 * @param {ProviderConfig} config
 * @returns {EmailSendResult}
 */
function skippedEmailResult(recipient, config) {
  if (recipient.notificationsEnabled !== true) {
    return { result: 'skipped', reason: 'notifications_disabled' };
  }
  if (config?.emailEnabled !== true) {
    return { result: 'skipped', reason: 'email_provider_disabled' };
  }
  if (!isValidEmailAddress(recipient.email)) {
    return { result: 'skipped', reason: 'invalid_email_address' };
  }
  return { result: 'skipped' };
}

/**
 * Map the aggregated per-channel results to the response HTTP status and body.
 *
 * - 200 when at least one channel is `sent` (Req 5.4).
 * - 422 when NO channel was deliverable, i.e. nothing was attempted (every
 *   result is `skipped`) (Req 3.5, Req 5.3).
 * - 502 when at least one channel was attempted and every attempted channel is
 *   `failed` (Req 5.5).
 *
 * @param {SmsSendResult} sms
 * @param {EmailSendResult} email
 * @returns {{ httpStatus: 200 | 422 | 502, body: object }}
 */
function mapHttpStatus(sms, email) {
  const results = { sms: sms.result, email: email.result };
  const attempted = [sms.result, email.result].filter(
    (r) => r === 'sent' || r === 'failed'
  );
  const anySent = sms.result === 'sent' || email.result === 'sent';

  if (anySent) {
    return { httpStatus: 200, body: { results } };
  }

  // Nothing was attempted -> no deliverable channel existed.
  if (attempted.length === 0) {
    return { httpStatus: 422, body: { error: { code: 'no_deliverable_channel' } } };
  }

  // At least one channel was attempted and none succeeded -> all failed.
  return { httpStatus: 502, body: { results } };
}

/**
 * Create a Notification_Service bound to its collaborators.
 *
 * @param {Object} deps
 * @param {(recipientId: string) => Promise<RecipientContext | null>} deps.loadRecipient
 *   Recipient loader (see recipient.js `createRecipientLoader`).
 * @param {(input: object) => Promise<{ ok: boolean, id?: string }>} deps.writeRecord
 *   Notification_Record writer (see record.js `createRecordWriter`).
 * @param {(message: string, phone: string) => Promise<SmsSendResult>} deps.sendSms
 *   SMS_Sender (see sms-sender.js `createSmsSender`).
 * @param {(msg: object, options?: object) => Promise<EmailSendResult>} deps.sendEmail
 *   Email_Sender (see email-sender.js `sendEmail`). Bound to its providers by
 *   the caller, or provided with an options object via `emailSenderOptions`.
 * @param {ProviderConfig} deps.config          Loaded provider configuration.
 * @param {object} [deps.emailSenderOptions]    Options object passed to `sendEmail`
 *   (e.g. `{ primary, fallback, timeoutMs }`) when the bound sender is the raw
 *   `sendEmail(msg, options)` export.
 * @param {(recipient: RecipientContext, opts?: object) => { sms: string, email: { subject: string, text: string, html: string } }} [deps.buildMessage]
 *   Optional message builder. Defaults to {@link buildReminderMessage}.
 * @param {string} [deps.frontendUrl]           Base URL used by the default message builder.
 * @returns {{ run: (recipientId: string) => Promise<NotificationResult> }}
 */
export function createNotificationService({
  loadRecipient,
  writeRecord,
  sendSms,
  sendEmail,
  config,
  emailSenderOptions,
  buildMessage = buildReminderMessage,
  frontendUrl,
} = {}) {
  if (typeof loadRecipient !== 'function') {
    throw new TypeError('createNotificationService requires a loadRecipient function');
  }
  if (typeof writeRecord !== 'function') {
    throw new TypeError('createNotificationService requires a writeRecord function');
  }
  if (typeof sendSms !== 'function') {
    throw new TypeError('createNotificationService requires a sendSms function');
  }
  if (typeof sendEmail !== 'function') {
    throw new TypeError('createNotificationService requires a sendEmail function');
  }

  /**
   * Persist the outcome and return the final NotificationResult. Persistence is
   * best-effort (the writer never throws); the record id is attached when
   * available.
   *
   * @param {string} recipientId
   * @param {'domestic' | 'international'} classification
   * @param {SmsSendResult} sms
   * @param {EmailSendResult} email
   * @returns {Promise<NotificationResult>}
   */
  async function finalize(recipientId, classification, sms, email, kind = 'reminder') {
    const { httpStatus, body } = mapHttpStatus(sms, email);

    const written = await writeRecord({
      recipientId,
      classification,
      sms,
      email,
      httpStatus,
      kind,
    });

    return {
      httpStatus,
      body,
      classification,
      sms,
      email,
      recordId: written?.id,
    };
  }

  /**
   * Run the pipeline for a single Recipient_Id.
   *
   * @param {string} recipientId
   * @param {Object} [options]
   * @param {(recipient: RecipientContext, opts?: object) => object} [options.buildMessage]
   *   Overrides the configured message builder for this run (used by the
   *   self-service test-send endpoints).
   * @param {'sms' | 'email'} [options.only]
   *   Restricts the run to a single channel. The other channel is recorded
   *   `skipped` with reason `channel_not_requested` and is never attempted.
   * @param {string} [options.kind='reminder']
   *   Recorded on the Notification_Record so test sends are distinguishable
   *   from real monthly reminders in the audit table.
   * @returns {Promise<NotificationResult>}
   */
  async function run(recipientId, options = {}) {
    const { buildMessage: buildMessageOverride, only, kind = 'reminder' } = options;
    const messageBuilder = buildMessageOverride || buildMessage;

    // Step 1: load identity strictly from recipientId (Req 9.5).
    const recipient = await loadRecipient(recipientId);
    if (!recipient) {
      // Unknown recipient -> nothing is deliverable.
      return {
        httpStatus: 422,
        body: { error: { code: 'no_deliverable_channel' } },
        sms: { result: 'skipped', reason: 'recipient_not_found' },
        email: { result: 'skipped', reason: 'recipient_not_found' },
      };
    }

    // Step 4 (classification is needed for both the short-circuit record and
    // deliverability): classify the recipient.
    const classification = classifyRecipient({
      country: recipient.country,
      phone: recipient.phone,
    });

    // Step 3: short-circuit when notifications are disabled (Req 4.1). No
    // sender/provider is invoked; every channel is recorded `skipped`; the
    // request maps to 422 no_deliverable_channel (Req 5.3 semantics).
    if (recipient.notificationsEnabled !== true) {
      const sms = { result: 'skipped', reason: 'notifications_disabled' };
      const email = { result: 'skipped', reason: 'notifications_disabled' };
      return finalize(recipientId, classification, sms, email, kind);
    }

    // Step 2: compute deliverability honoring preferences + provider config.
    const deliverability = computeDeliverability(recipient, classification, config);

    // Step 5: route to the channels to attempt.
    const { channels } = routeChannels(classification, deliverability);
    // `only` narrows the routing decision; it can never widen it, so a channel
    // the router excluded stays excluded.
    const selected = new Set(only ? channels.filter((c) => c === only) : channels);

    // Build the message content once for the selected channels.
    const message = messageBuilder(recipient, { frontendUrl });

    // Step 6 + 7: invoke senders for selected channels; record `skipped` with
    // a meaningful reason for excluded channels.
    let sms;
    if (selected.has('sms')) {
      // Req 2.5: send SMS via the configured primary transport.
      sms = await sendSms(message.sms, recipient.phone);
    } else if (only && only !== 'sms') {
      sms = { result: 'skipped', reason: 'channel_not_requested' };
    } else {
      sms = skippedSmsResult(recipient, classification, config);
    }

    let email;
    if (selected.has('email')) {
      // Req 2.6 / 3.3: send email via the configured primary transport.
      // `sendEmail` may be a fully-bound sender or the raw export expecting an
      // options object; support both by passing emailSenderOptions when given.
      email = emailSenderOptions
        ? await sendEmail(message.email, emailSenderOptions)
        : await sendEmail(message.email);
    } else if (only && only !== 'email') {
      email = { result: 'skipped', reason: 'channel_not_requested' };
    } else {
      email = skippedEmailResult(recipient, config);
    }

    // Steps 8 + 9: map status and persist the Notification_Record.
    return finalize(recipientId, classification, sms, email, kind);
  }

  return { run };
}

export default createNotificationService;
