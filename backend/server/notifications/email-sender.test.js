// Feature: notification-system - Email_Sender
//
// Covers Requirements 7.1-7.5 and 8.4-8.7, plus
// Property 6: Email Validation Invariant
// Property 8: Fallback Boundedness (email half).

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { sendEmail } from './email-sender.js';

/** A recording EmailProvider whose outcome is scripted. */
function stubProvider(id, outcome) {
  const calls = [];
  return {
    id,
    calls,
    async send(msg) {
      calls.push(msg);
      return outcome;
    },
  };
}

const validMsg = {
  to: 'devotee@example.com',
  subject: 'Monthly Donation Reminder',
  text: 'Namaste',
  html: '<p>Namaste</p>',
};

describe('sendEmail - address validation (Req 7.4)', () => {
  it('skips without a provider call when `to` is missing', async () => {
    const primary = stubProvider('resend', { ok: true });
    const result = await sendEmail({ ...validMsg, to: undefined }, { primary });

    expect(result).toEqual({ result: 'skipped', reason: 'invalid_email_address' });
    expect(primary.calls).toHaveLength(0);
  });

  it('skips without a provider call when `to` is malformed', async () => {
    const primary = stubProvider('resend', { ok: true });
    for (const to of ['', '   ', 'not-an-email', 'a@b', 'a b@c.com', '@example.com']) {
      const result = await sendEmail({ ...validMsg, to }, { primary });
      expect(result.result).toBe('skipped');
      expect(result.reason).toBe('invalid_email_address');
    }
    expect(primary.calls).toHaveLength(0);
  });
});

describe('sendEmail - content validation (Req 7.5)', () => {
  it('skips when the subject is empty', async () => {
    const primary = stubProvider('resend', { ok: true });
    const result = await sendEmail({ ...validMsg, subject: '   ' }, { primary });

    expect(result).toEqual({ result: 'skipped', reason: 'invalid_email_content' });
    expect(primary.calls).toHaveLength(0);
  });

  it('skips when both text and html are absent', async () => {
    const primary = stubProvider('resend', { ok: true });
    const result = await sendEmail(
      { to: validMsg.to, subject: 'Hi', text: '', html: '' },
      { primary },
    );

    expect(result).toEqual({ result: 'skipped', reason: 'invalid_email_content' });
    expect(primary.calls).toHaveLength(0);
  });

  it('accepts a message with only text, or only html', async () => {
    const a = stubProvider('resend', { ok: true });
    await expect(sendEmail({ to: validMsg.to, subject: 'Hi', text: 'body' }, { primary: a }))
      .resolves.toEqual({ result: 'sent', transport: 'resend' });

    const b = stubProvider('resend', { ok: true });
    await expect(sendEmail({ to: validMsg.to, subject: 'Hi', html: '<p>b</p>' }, { primary: b }))
      .resolves.toEqual({ result: 'sent', transport: 'resend' });
  });

  it('checks the address before the content', async () => {
    const primary = stubProvider('resend', { ok: true });
    const result = await sendEmail({ to: 'bad', subject: '', text: '' }, { primary });
    expect(result.reason).toBe('invalid_email_address');
  });
});

describe('sendEmail - dispatch (Req 7.1 - 7.3, 8.4 - 8.7)', () => {
  it('passes the full message through to the provider', async () => {
    const primary = stubProvider('resend', { ok: true });
    await sendEmail(validMsg, { primary });

    expect(primary.calls[0]).toEqual({
      to: validMsg.to,
      subject: validMsg.subject,
      text: validMsg.text,
      html: validMsg.html,
    });
  });

  it('falls back exactly once when the primary fails', async () => {
    const primary = stubProvider('resend', { ok: false, reason: 'resend_down' });
    const fallback = stubProvider('nodemailer', { ok: true });

    const result = await sendEmail(validMsg, { primary, fallback });

    expect(result).toEqual({ result: 'sent', transport: 'nodemailer' });
    expect(primary.calls).toHaveLength(1);
    expect(fallback.calls).toHaveLength(1);
  });

  it('records the primary failure when no fallback is configured (Req 8.5)', async () => {
    const primary = stubProvider('resend', { ok: false, reason: 'resend_down' });
    const result = await sendEmail(validMsg, { primary });

    expect(result).toEqual({ result: 'failed', transport: 'resend', reason: 'resend_down' });
  });

  it('records the fallback failure and stops when both fail (Req 8.7)', async () => {
    const primary = stubProvider('resend', { ok: false, reason: 'p' });
    const fallback = stubProvider('nodemailer', { ok: false, reason: 'f' });

    const result = await sendEmail(validMsg, { primary, fallback });

    expect(result).toEqual({ result: 'failed', transport: 'nodemailer', reason: 'f' });
  });

  it('treats a throwing provider as a failure', async () => {
    const primary = {
      id: 'resend',
      async send() {
        throw new Error('ECONNRESET');
      },
    };
    const result = await sendEmail(validMsg, { primary });

    expect(result.result).toBe('failed');
    expect(result.reason).toBe('ECONNRESET');
  });

  it('times out a hanging provider and falls back (Req 7.3)', async () => {
    vi.useFakeTimers();
    try {
      const primary = { id: 'resend', send: () => new Promise(() => { /* never settles */ }) };
      const fallback = stubProvider('nodemailer', { ok: true });

      const pending = sendEmail(validMsg, { primary, fallback, timeoutMs: 10_000 });
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(pending).resolves.toEqual({ result: 'sent', transport: 'nodemailer' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Feature: notification-system, Property 6: Email Validation Invariant', () => {
  const toArb = fc.oneof(
    fc.stringMatching(/^[a-z]{3,8}@[a-z]{3,8}\.[a-z]{2,4}$/),
    fc.constantFrom('', '   ', 'nope', 'a@b', null, undefined),
    fc.string(),
  );
  const textArb = fc.oneof(fc.constantFrom('', '   ', 'body'), fc.string());

  it('never calls a provider for an invalid address or invalid content', async () => {
    await fc.assert(
      fc.asyncProperty(toArb, textArb, textArb, textArb, async (to, subject, text, html) => {
        const primary = stubProvider('resend', { ok: true });
        const result = await sendEmail({ to, subject, text, html }, { primary });

        if (result.result === 'skipped') {
          const expected =
            result.reason === 'invalid_email_address' ||
            result.reason === 'invalid_email_content';
          return expected && primary.calls.length === 0;
        }
        // Attempted: address and content must both have been valid.
        return primary.calls.length === 1;
      }),
      { numRuns: 300 },
    );
  });
});

describe('Feature: notification-system, Property 8: Fallback Boundedness (email)', () => {
  it('makes at most one fallback attempt, and only after a primary failure', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (primaryOk, fallbackOk) => {
        const primary = stubProvider('resend', { ok: primaryOk, reason: 'p' });
        const fallback = stubProvider('nodemailer', { ok: fallbackOk, reason: 'f' });

        await sendEmail(validMsg, { primary, fallback });

        if (primaryOk) return fallback.calls.length === 0;
        return primary.calls.length === 1 && fallback.calls.length === 1;
      }),
      { numRuns: 100 },
    );
  });
});
