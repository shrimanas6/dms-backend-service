// Notification_Record persistence (Notification_Service)
//
// Writes exactly one `notification_records` row per notification attempt using
// the service-role Supabase client (bypasses RLS, consistent with how other
// backend-only tables are written). Captures the recipient classification, the
// per-channel outcome (result / transport / reason) for SMS and email, and the
// HTTP status returned to the caller.
//
// Secret-safety rule: the `reason` strings originate from the provider adapters
// and senders, which already sanitize provider errors. This module stores them
// verbatim and never introduces secret values (API keys, tokens, passwords).
//
// Persistence is best-effort: an insertion failure is logged (without secrets)
// and reported in the returned outcome, but it does NOT throw so a storage
// hiccup can never crash an otherwise-successful request.
//
// Requirements: 6.3, 7.3, 8.3, 8.4

/**
 * @typedef {Object} ChannelSendResult
 * @property {'sent' | 'skipped' | 'failed'} result
 * @property {('fast2sms' | 'twilio' | 'resend' | 'nodemailer')} [transport]
 * @property {string} [reason]
 */

/**
 * @typedef {Object} WriteRecordInput
 * @property {string} recipientId - Recipient_Id (profiles.id).
 * @property {'domestic' | 'international'} classification
 * @property {ChannelSendResult} [sms]   - SmsSendResult-shaped outcome.
 * @property {ChannelSendResult} [email] - EmailSendResult-shaped outcome.
 * @property {number} httpStatus - HTTP status returned for the request.
 * @property {'reminder' | 'test'} [kind='reminder'] - What triggered the send.
 */

/**
 * @typedef {Object} WriteRecordOutcome
 * @property {boolean} ok - True when the row was persisted successfully.
 * @property {string} [id] - The generated row id when persisted.
 * @property {string} [error] - Non-secret error description when persistence failed.
 */

/**
 * Normalize a per-channel send result into the flat column values, tolerating
 * a missing channel (e.g. no SMS attempted at all).
 *
 * @param {ChannelSendResult | undefined | null} channel
 * @returns {{ result: string | null, transport: string | null, reason: string | null }}
 */
function toColumns(channel) {
  if (!channel || typeof channel !== 'object') {
    return { result: null, transport: null, reason: null };
  }
  return {
    result: channel.result ?? null,
    transport: channel.transport ?? null,
    reason: channel.reason ?? null,
  };
}

/**
 * Create a Notification_Record writer bound to a service-role Supabase client.
 *
 * The client is injected so the persistence layer can be unit-tested with a
 * fake client (no real network / database access).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabaseAdmin
 *   A Supabase client created with the service-role key.
 * @returns {{ writeRecord(input: WriteRecordInput): Promise<WriteRecordOutcome> }}
 */
export function createRecordWriter(supabaseAdmin) {
  if (!supabaseAdmin || typeof supabaseAdmin.from !== 'function') {
    throw new TypeError('createRecordWriter requires a Supabase client');
  }

  /**
   * Persist one notification_records row. Never throws: on any failure it logs
   * a non-secret message and returns `{ ok: false, error }`.
   *
   * @param {WriteRecordInput} input
   * @returns {Promise<WriteRecordOutcome>}
   */
  async function writeRecord({ recipientId, classification, sms, email, httpStatus, kind }) {
    const smsCols = toColumns(sms);
    const emailCols = toColumns(email);

    const row = {
      recipient_id: recipientId,
      classification,
      kind: kind || 'reminder',
      sms_result: smsCols.result,
      sms_transport: smsCols.transport,
      sms_reason: smsCols.reason,
      email_result: emailCols.result,
      email_transport: emailCols.transport,
      email_reason: emailCols.reason,
      http_status: httpStatus,
    };

    try {
      const { data, error } = await supabaseAdmin
        .from('notification_records')
        .insert(row)
        .select('id')
        .single();

      if (error) {
        // Log the DB error message only (no row contents / secrets).
        console.error('[notification-record] insert failed:', error.message);
        return { ok: false, error: error.message };
      }

      return { ok: true, id: data?.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[notification-record] insert threw:', message);
      return { ok: false, error: message };
    }
  }

  return { writeRecord };
}

export default createRecordWriter;
