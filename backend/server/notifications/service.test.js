// Feature: notification-system - Notification_Service orchestrator
//
// End-to-end over the real modules with only the provider adapters and the
// Supabase client mocked. This is the layer that caught the defect where the
// reminder message carried no `to` address, so every email was silently
// skipped: see "sends a real address to the email provider".
//
// Covers Requirements 2.5, 2.6, 3.3-3.5, 4.1, 5.1-5.5, 9.5, plus
// Property 4: Notifications Disabled Short-Circuits
// Property 7: HTTP Status Mapping.

import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import {
  createNotificationService,
  buildReminderMessage,
  buildTestMessage,
} from './service.js';
import { createSmsSender } from './sms-sender.js';
import { sendEmail as sendEmailRaw } from './email-sender.js';

const ENABLED_CONFIG = { smsEnabled: true, emailEnabled: true };

const RAVI = {
  recipientId: 'ravi',
  name: 'Ravi',
  email: 'ravi@example.com',
  phone: '9876543210',
  country: 'India',
  notificationsEnabled: true,
  smsEnabled: true,
};

const ANITA = {
  ...RAVI,
  recipientId: 'anita',
  name: 'Anita',
  email: 'anita@example.com',
  country: 'United Kingdom',
};

/**
 * Wires the REAL senders to recording provider stubs, so the assertions below
 * exercise the same validation and dispatch code the server runs.
 */
function buildHarness(recipient, { config = ENABLED_CONFIG, smsOk = true, emailOk = true } = {}) {
  const smsProvider = {
    id: 'fast2sms',
    calls: [],
    async send(number10, message) {
      smsProvider.calls.push({ number10, message });
      return { ok: smsOk, reason: smsOk ? undefined : 'sms_provider_error' };
    },
  };

  const emailProvider = {
    id: 'resend',
    calls: [],
    async send(msg) {
      emailProvider.calls.push(msg);
      return { ok: emailOk, reason: emailOk ? undefined : 'email_provider_error' };
    },
  };

  const records = [];

  const service = createNotificationService({
    loadRecipient: async (id) => (recipient && recipient.recipientId === id ? recipient : null),
    writeRecord: async (row) => {
      records.push(row);
      return { ok: true, id: `rec-${records.length}` };
    },
    sendSms: createSmsSender({ primary: smsProvider }),
    sendEmail: sendEmailRaw,
    emailSenderOptions: { primary: emailProvider },
    config,
    frontendUrl: 'https://temple.example.com',
  });

  return { service, smsProvider, emailProvider, records };
}

describe('buildReminderMessage', () => {
  it('includes the recipient address on the email message', () => {
    // Without `to`, Email_Sender rejects the message before it reaches a
    // provider and every email is skipped as invalid_email_address.
    const msg = buildReminderMessage(RAVI, { frontendUrl: 'https://temple.example.com' });
    expect(msg.email.to).toBe('ravi@example.com');
    expect(msg.email.subject).toBeTruthy();
    expect(msg.email.text).toBeTruthy();
    expect(msg.email.html).toBeTruthy();
  });

  it('falls back to a neutral salutation when no name is stored', () => {
    const msg = buildReminderMessage({ ...RAVI, name: '  ' });
    expect(msg.sms).toContain('Devotee');
    expect(msg.email.text).toContain('Devotee');
  });

  it('points at the configured frontend dashboard', () => {
    const msg = buildReminderMessage(RAVI, { frontendUrl: 'https://temple.example.com' });
    expect(msg.sms).toContain('https://temple.example.com/dashboard');
  });
});

describe('buildTestMessage', () => {
  it('also carries the recipient address', () => {
    expect(buildTestMessage(RAVI).email.to).toBe('ravi@example.com');
  });

  it('null address for a recipient with no email on file', () => {
    expect(buildTestMessage({ ...RAVI, email: null }).email.to).toBeNull();
  });
});

describe('domestic recipient (Req 2.5, 2.6, 5.4)', () => {
  it('sends on both channels and returns 200', async () => {
    const { service, smsProvider, emailProvider } = buildHarness(RAVI);

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(200);
    expect(out.classification).toBe('domestic');
    expect(out.sms).toEqual({ result: 'sent', transport: 'fast2sms' });
    expect(out.email).toEqual({ result: 'sent', transport: 'resend' });
    expect(smsProvider.calls).toHaveLength(1);
    expect(emailProvider.calls).toHaveLength(1);
  });

  it('sends a real address to the email provider', async () => {
    // The regression test for the skipped-email defect.
    const { service, emailProvider } = buildHarness(RAVI);

    await service.run('ravi');

    expect(emailProvider.calls).toHaveLength(1);
    expect(emailProvider.calls[0].to).toBe('ravi@example.com');
  });

  it('sends the normalized 10-digit number to the SMS provider', async () => {
    const { service, smsProvider } = buildHarness({ ...RAVI, phone: '+91 98765-43210' });
    await service.run('ravi');
    expect(smsProvider.calls[0].number10).toBe('9876543210');
  });

  it('skips SMS with sms_disabled when the devotee turned SMS off (Req 4.2)', async () => {
    const { service, smsProvider } = buildHarness({ ...RAVI, smsEnabled: false });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(200);
    expect(out.sms).toEqual({ result: 'skipped', reason: 'sms_disabled' });
    expect(out.email.result).toBe('sent');
    expect(smsProvider.calls).toHaveLength(0);
  });

  it('skips SMS with invalid_phone_number when no usable number is stored (Req 5.2)', async () => {
    const { service, smsProvider } = buildHarness({ ...RAVI, phone: null });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(200);
    expect(out.sms).toEqual({ result: 'skipped', reason: 'invalid_phone_number' });
    expect(smsProvider.calls).toHaveLength(0);
  });

  it('skips email with invalid_email_address when no email is stored (Req 5.1)', async () => {
    const { service, emailProvider } = buildHarness({ ...RAVI, email: null });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(200);
    expect(out.sms.result).toBe('sent');
    expect(out.email).toEqual({ result: 'skipped', reason: 'invalid_email_address' });
    expect(emailProvider.calls).toHaveLength(0);
  });
});

describe('international recipient (Req 3.3 - 3.5)', () => {
  it('emails only, and never touches the SMS provider', async () => {
    const { service, smsProvider, emailProvider } = buildHarness(ANITA);

    const out = await service.run('anita');

    expect(out.httpStatus).toBe(200);
    expect(out.classification).toBe('international');
    expect(out.sms).toEqual({ result: 'skipped', reason: 'international_recipient' });
    expect(out.email).toEqual({ result: 'sent', transport: 'resend' });
    expect(smsProvider.calls).toHaveLength(0);
    expect(emailProvider.calls).toHaveLength(1);
  });

  it('returns 422 when email is the only channel and it is not deliverable (Req 3.5)', async () => {
    const { service } = buildHarness({ ...ANITA, email: null });

    const out = await service.run('anita');

    expect(out.httpStatus).toBe(422);
    expect(out.body).toEqual({ error: { code: 'no_deliverable_channel' } });
  });
});

describe('preferences and configuration', () => {
  it('short-circuits to 422 with no provider calls when notifications are off (Req 4.1)', async () => {
    const { service, smsProvider, emailProvider, records } = buildHarness({
      ...RAVI,
      notificationsEnabled: false,
    });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(422);
    expect(out.sms).toEqual({ result: 'skipped', reason: 'notifications_disabled' });
    expect(out.email).toEqual({ result: 'skipped', reason: 'notifications_disabled' });
    expect(smsProvider.calls).toHaveLength(0);
    expect(emailProvider.calls).toHaveLength(0);
    expect(records).toHaveLength(1); // still audited
  });

  it('never attempts a channel disabled in provider config (Req 10.2)', async () => {
    const { service, smsProvider, emailProvider } = buildHarness(RAVI, {
      config: { smsEnabled: false, emailEnabled: true },
    });

    const out = await service.run('ravi');

    expect(out.sms).toEqual({ result: 'skipped', reason: 'sms_provider_disabled' });
    expect(smsProvider.calls).toHaveLength(0);
    expect(emailProvider.calls).toHaveLength(1);
  });

  it('returns 422 when both channels are disabled in config', async () => {
    const { service } = buildHarness(RAVI, {
      config: { smsEnabled: false, emailEnabled: false },
    });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(422);
  });
});

describe('failure mapping (Req 5.5)', () => {
  it('returns 502 when every attempted channel fails', async () => {
    const { service } = buildHarness(RAVI, { smsOk: false, emailOk: false });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(502);
    expect(out.body).toEqual({ results: { sms: 'failed', email: 'failed' } });
  });

  it('returns 200 when one channel succeeds and the other fails', async () => {
    const { service } = buildHarness(RAVI, { smsOk: false, emailOk: true });

    const out = await service.run('ravi');

    expect(out.httpStatus).toBe(200);
    expect(out.sms.result).toBe('failed');
    expect(out.email.result).toBe('sent');
  });

  it('returns 422 for an unknown recipient without contacting a provider', async () => {
    const { service, smsProvider, emailProvider } = buildHarness(RAVI);

    const out = await service.run('someone-else');

    expect(out.httpStatus).toBe(422);
    expect(out.sms.reason).toBe('recipient_not_found');
    expect(smsProvider.calls).toHaveLength(0);
    expect(emailProvider.calls).toHaveLength(0);
  });
});

describe('audit record', () => {
  it('records the classification, both outcomes, the status and the kind', async () => {
    const { service, records } = buildHarness(RAVI);

    await service.run('ravi');

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      recipientId: 'ravi',
      classification: 'domestic',
      httpStatus: 200,
      kind: 'reminder',
    });
    expect(records[0].sms).toEqual({ result: 'sent', transport: 'fast2sms' });
    expect(records[0].email).toEqual({ result: 'sent', transport: 'resend' });
  });

  it('marks self-service test sends as kind=test', async () => {
    const { service, records } = buildHarness(RAVI);

    await service.run('ravi', { buildMessage: buildTestMessage, only: 'email', kind: 'test' });

    expect(records[0].kind).toBe('test');
  });
});

describe('single-channel test sends', () => {
  it('only=email leaves the SMS provider untouched', async () => {
    const { service, smsProvider, emailProvider } = buildHarness(RAVI);

    const out = await service.run('ravi', {
      buildMessage: buildTestMessage,
      only: 'email',
      kind: 'test',
    });

    expect(out.email.result).toBe('sent');
    expect(out.sms).toEqual({ result: 'skipped', reason: 'channel_not_requested' });
    expect(smsProvider.calls).toHaveLength(0);
    expect(emailProvider.calls[0].subject).toContain('Test');
  });

  it('only=sms cannot widen routing for an international recipient', async () => {
    // `only` narrows; it must never make SMS reachable for someone the router
    // already excluded.
    const { service, smsProvider } = buildHarness(ANITA);

    const out = await service.run('anita', { only: 'sms', kind: 'test' });

    expect(out.sms).toEqual({ result: 'skipped', reason: 'international_recipient' });
    expect(smsProvider.calls).toHaveLength(0);
  });
});

describe('Feature: notification-system, Property 9: Identity Integrity (Req 9.5)', () => {
  it('acts only on the recipient id it is given', async () => {
    const loadRecipient = vi.fn(async () => RAVI);
    const service = createNotificationService({
      loadRecipient,
      writeRecord: async () => ({ ok: true, id: 'r' }),
      sendSms: async () => ({ result: 'sent', transport: 'fast2sms' }),
      sendEmail: async () => ({ result: 'sent', transport: 'resend' }),
      config: ENABLED_CONFIG,
    });

    await service.run('recipient-from-jwt');

    expect(loadRecipient).toHaveBeenCalledExactlyOnceWith('recipient-from-jwt');
  });
});

describe('Feature: notification-system, Property 4: Notifications Disabled Short-Circuits', () => {
  it('never invokes a provider for a recipient who has opted out', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('India', 'United Kingdom', '', null),
        fc.constantFrom('9876543210', '+14155551234', null),
        fc.boolean(),
        async (country, phone, smsEnabled) => {
          const { service, smsProvider, emailProvider } = buildHarness({
            ...RAVI,
            country,
            phone,
            smsEnabled,
            notificationsEnabled: false,
          });

          const out = await service.run('ravi');

          return (
            out.sms.result === 'skipped' &&
            out.email.result === 'skipped' &&
            smsProvider.calls.length === 0 &&
            emailProvider.calls.length === 0
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('Feature: notification-system, Property 7: HTTP Status Mapping', () => {
  it('maps 200 / 422 / 502 exactly as specified', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('India', 'United Kingdom'),
        fc.constantFrom('9876543210', null),
        fc.constantFrom('ravi@example.com', null),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (country, phone, email, smsEnabled, smsOk, emailOk) => {
          const { service } = buildHarness(
            { ...RAVI, country, phone, email, smsEnabled },
            { smsOk, emailOk },
          );

          const out = await service.run('ravi');

          const results = [out.sms.result, out.email.result];
          const anySent = results.includes('sent');
          const attempted = results.filter((r) => r === 'sent' || r === 'failed');

          if (anySent) return out.httpStatus === 200;
          if (attempted.length === 0) return out.httpStatus === 422;
          return out.httpStatus === 502;
        },
      ),
      { numRuns: 300 },
    );
  });
});
