// Feature: notification-system - SMS_Sender
//
// Covers Requirements 6.1-6.4 and 8.3, 8.5-8.7, plus
// Property 5: Phone Normalization Invariant
// Property 8: Fallback Boundedness (SMS half).

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { normalizePhone, isValidDomesticNumber, createSmsSender } from './sms-sender.js';

/** A recording SmsProvider whose outcome is scripted per call. */
function stubProvider(id, outcomes) {
  const queue = Array.isArray(outcomes) ? [...outcomes] : [outcomes];
  const calls = [];
  return {
    id,
    calls,
    async send(number10, message) {
      calls.push({ number10, message });
      return queue.length > 1 ? queue.shift() : queue[0];
    },
  };
}

describe('normalizePhone (Req 6.1)', () => {
  it('leaves a clean 10-digit number alone', () => {
    expect(normalizePhone('9876543210')).toBe('9876543210');
  });

  it('strips a +91 country code', () => {
    expect(normalizePhone('+919876543210')).toBe('9876543210');
  });

  it('strips separators before deciding', () => {
    expect(normalizePhone('+91 98765-43210')).toBe('9876543210');
    expect(normalizePhone('(98765) 43210')).toBe('9876543210');
  });

  it('strips a bare 91 country code from a 12-digit number', () => {
    expect(normalizePhone('919876543210')).toBe('9876543210');
  });

  it('strips a trunk zero from an 11-digit number', () => {
    expect(normalizePhone('09876543210')).toBe('9876543210');
  });

  it('does NOT strip 91 from a valid 10-digit number in the 91x series', () => {
    // Regression: stripping unconditionally produced an 8-digit number, so every
    // devotee on a 91xxxxxxxx number silently stopped receiving SMS.
    expect(normalizePhone('9198765432')).toBe('9198765432');
    expect(isValidDomesticNumber(normalizePhone('9198765432'))).toBe(true);
  });

  it('does NOT strip a leading 0 from a valid 10-digit number', () => {
    // 0xxxxxxxxx is not a valid mobile number anyway, but the strip must not
    // manufacture a 9-digit number out of it.
    expect(normalizePhone('0987654321')).toBe('0987654321');
  });

  it('returns an empty string for non-strings', () => {
    expect(normalizePhone(null)).toBe('');
    expect(normalizePhone(undefined)).toBe('');
    expect(normalizePhone(9876543210)).toBe('');
  });
});

describe('isValidDomesticNumber (Req 6.4)', () => {
  it('accepts 10 digits starting 6-9', () => {
    for (const n of ['6123456789', '7123456789', '8123456789', '9123456789']) {
      expect(isValidDomesticNumber(n)).toBe(true);
    }
  });

  it('rejects the wrong length or a leading 0-5', () => {
    for (const n of ['', '912345678', '91234567890', '5123456789', '0123456789', 'abcdefghij']) {
      expect(isValidDomesticNumber(n)).toBe(false);
    }
  });
});

describe('createSmsSender - dispatch (Req 6.2, 6.3, 8.3, 8.5 - 8.7)', () => {
  it('sends through the primary and reports its transport id', async () => {
    const primary = stubProvider('fast2sms', { ok: true });
    const sendSms = createSmsSender({ primary });

    const result = await sendSms('hello', '9876543210');

    expect(result).toEqual({ result: 'sent', transport: 'fast2sms' });
    expect(primary.calls).toHaveLength(1);
    expect(primary.calls[0].number10).toBe('9876543210');
  });

  it('skips an invalid number without calling any provider (Req 6.4)', async () => {
    const primary = stubProvider('fast2sms', { ok: true });
    const fallback = stubProvider('twilio', { ok: true });
    const sendSms = createSmsSender({ primary, fallback });

    const result = await sendSms('hello', '12345');

    expect(result).toEqual({ result: 'skipped', reason: 'invalid_phone_number' });
    expect(primary.calls).toHaveLength(0);
    expect(fallback.calls).toHaveLength(0);
  });

  it('falls back exactly once when the primary fails', async () => {
    const primary = stubProvider('fast2sms', { ok: false, reason: 'gateway_down' });
    const fallback = stubProvider('twilio', { ok: true });
    const sendSms = createSmsSender({ primary, fallback });

    const result = await sendSms('hello', '9876543210');

    expect(result).toEqual({ result: 'sent', transport: 'twilio' });
    expect(primary.calls).toHaveLength(1);
    expect(fallback.calls).toHaveLength(1);
  });

  it('records the primary failure when no fallback is configured (Req 8.5)', async () => {
    const primary = stubProvider('fast2sms', { ok: false, reason: 'gateway_down' });
    const sendSms = createSmsSender({ primary });

    const result = await sendSms('hello', '9876543210');

    expect(result).toEqual({ result: 'failed', transport: 'fast2sms', reason: 'gateway_down' });
  });

  it('records the FALLBACK failure and stops when both fail (Req 8.7)', async () => {
    const primary = stubProvider('fast2sms', { ok: false, reason: 'primary_down' });
    const fallback = stubProvider('twilio', { ok: false, reason: 'fallback_down' });
    const sendSms = createSmsSender({ primary, fallback });

    const result = await sendSms('hello', '9876543210');

    expect(result).toEqual({ result: 'failed', transport: 'twilio', reason: 'fallback_down' });
    expect(primary.calls).toHaveLength(1);
    expect(fallback.calls).toHaveLength(1);
  });

  it('treats a provider that throws as a failure rather than propagating', async () => {
    const primary = {
      id: 'fast2sms',
      async send() {
        throw new Error('socket hang up');
      },
    };
    const sendSms = createSmsSender({ primary });

    const result = await sendSms('hello', '9876543210');

    expect(result.result).toBe('failed');
    expect(result.reason).toBe('socket hang up');
  });

  it('times out a hanging provider and falls back (Req 6.3)', async () => {
    vi.useFakeTimers();
    try {
      const primary = { id: 'fast2sms', send: () => new Promise(() => { /* never settles */ }) };
      const fallback = stubProvider('twilio', { ok: true });
      const sendSms = createSmsSender({ primary, fallback, timeoutMs: 10_000 });

      const pending = sendSms('hello', '9876543210');
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(pending).resolves.toEqual({ result: 'sent', transport: 'twilio' });
      expect(fallback.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects construction without a usable primary', () => {
    expect(() => createSmsSender({})).toThrow();
    expect(() => createSmsSender({ primary: { id: 'x' } })).toThrow();
  });
});

describe('Feature: notification-system, Property 5: Phone Normalization Invariant', () => {
  const phoneArb = fc.oneof(
    fc.stringMatching(/^[6-9][0-9]{9}$/),
    fc.stringMatching(/^\+91[6-9][0-9]{9}$/),
    fc.stringMatching(/^91[6-9][0-9]{9}$/),
    fc.stringMatching(/^0[6-9][0-9]{9}$/),
    fc.stringMatching(/^[0-9]{1,15}$/),
    fc.constantFrom('', '   ', 'abc', '+1 555 123 4567'),
    fc.string(),
  );

  it('either attempts a send with a valid number, or skips with no provider call', async () => {
    await fc.assert(
      fc.asyncProperty(phoneArb, async (phone) => {
        const primary = stubProvider('fast2sms', { ok: true });
        const sendSms = createSmsSender({ primary });

        const result = await sendSms('msg', phone);

        if (result.result === 'skipped') {
          return result.reason === 'invalid_phone_number' && primary.calls.length === 0;
        }
        // Anything that was attempted must have been attempted with a number
        // that passes the domestic-validity rule.
        return (
          primary.calls.length === 1 &&
          isValidDomesticNumber(primary.calls[0].number10)
        );
      }),
      { numRuns: 300 },
    );
  });
});

describe('Feature: notification-system, Property 8: Fallback Boundedness (SMS)', () => {
  it('makes at most one fallback attempt, and only after a primary failure', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (primaryOk, fallbackOk) => {
        const primary = stubProvider('fast2sms', { ok: primaryOk, reason: 'p' });
        const fallback = stubProvider('twilio', { ok: fallbackOk, reason: 'f' });
        const sendSms = createSmsSender({ primary, fallback });

        await sendSms('msg', '9876543210');

        if (primaryOk) return fallback.calls.length === 0;
        return primary.calls.length === 1 && fallback.calls.length === 1;
      }),
      { numRuns: 100 },
    );
  });
});
