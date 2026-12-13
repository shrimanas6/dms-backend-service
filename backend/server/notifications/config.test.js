// Feature: notification-system - Config_Loader
//
// Covers Requirements 10.1-10.5, plus Property 10: Config Safety.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { loadProviderConfig } from './config.js';

const FULL_TWILIO = { TWILIO_SID: 'sid', TWILIO_AUTH_TOKEN: 'tok', TWILIO_PHONE: '+15550001111' };
const FULL_SMTP = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_USER: 'u', SMTP_PASS: 'p' };

/**
 * Secret values used in the Property 10 run, chosen to be distinctive strings.
 * Short values like 'p' or 'sid' would appear as substrings of ordinary English
 * warning text and make the leak check fire on nothing.
 */
const SECRET_TWILIO = {
  TWILIO_SID: 'ACxxSECRETxxSID',
  TWILIO_AUTH_TOKEN: 'SECRET-twilio-auth-token',
  TWILIO_PHONE: '+15550001111',
};
const SECRET_VALUES = [
  SECRET_TWILIO.TWILIO_SID,
  SECRET_TWILIO.TWILIO_AUTH_TOKEN,
  'SECRET-fast2sms-api-key',
  'SECRET-resend-api-key',
];

describe('loadProviderConfig - defaults (Req 10.1)', () => {
  it('defaults to fast2sms and resend when no selection is set', () => {
    const cfg = loadProviderConfig({});
    expect(cfg.smsProviderId).toBe('fast2sms');
    expect(cfg.emailProviderId).toBe('resend');
  });

  it('lower-cases and trims the selected provider ids', () => {
    const cfg = loadProviderConfig({
      NOTIFY_SMS_PROVIDER: '  TWILIO ',
      NOTIFY_EMAIL_PROVIDER: 'NodeMailer',
      ...FULL_TWILIO,
      ...FULL_SMTP,
    });
    expect(cfg.smsProviderId).toBe('twilio');
    expect(cfg.emailProviderId).toBe('nodemailer');
    expect(cfg.smsEnabled).toBe(true);
    expect(cfg.emailEnabled).toBe(true);
  });
});

describe('loadProviderConfig - missing credentials disable the channel (Req 10.2, 10.3)', () => {
  it('disables SMS when the Fast2SMS key is missing, naming the variable', () => {
    const cfg = loadProviderConfig({ NOTIFY_SMS_PROVIDER: 'fast2sms' });
    expect(cfg.smsEnabled).toBe(false);
    expect(cfg.warnings.some((w) => w.includes('FAST2SMS_API_KEY'))).toBe(true);
  });

  it('disables email and names EVERY missing Resend setting', () => {
    const cfg = loadProviderConfig({ NOTIFY_EMAIL_PROVIDER: 'resend' });
    expect(cfg.emailEnabled).toBe(false);
    const warning = cfg.warnings.find((w) => w.includes('resend'));
    expect(warning).toContain('RESEND_API_KEY');
    expect(warning).toContain('RESEND_FROM');
  });

  it('disables email when only the sender address is missing', () => {
    const cfg = loadProviderConfig({
      NOTIFY_EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'super-secret-resend-key',
    });
    expect(cfg.emailEnabled).toBe(false);
    const warning = cfg.warnings.find((w) => w.includes('resend'));
    expect(warning).toContain('RESEND_FROM');
    expect(warning).not.toContain('RESEND_API_KEY');
  });

  it('disables SMS when twilio is primary but its credentials are incomplete', () => {
    const cfg = loadProviderConfig({ NOTIFY_SMS_PROVIDER: 'twilio', TWILIO_SID: 'sid' });
    expect(cfg.smsEnabled).toBe(false);
    expect(cfg.warnings.some((w) => w.includes('TWILIO_AUTH_TOKEN'))).toBe(true);
  });

  it('enables both channels when everything is present', () => {
    const cfg = loadProviderConfig({
      FAST2SMS_API_KEY: 'super-secret-fast2sms-key',
      RESEND_API_KEY: 'super-secret-resend-key',
      RESEND_FROM: 'temple@example.com',
      ...FULL_TWILIO,
      ...FULL_SMTP,
    });
    expect(cfg).toMatchObject({
      smsEnabled: true,
      emailEnabled: true,
      smsFallbackConfigured: true,
      emailFallbackConfigured: true,
      warnings: [],
    });
  });
});

describe('loadProviderConfig - unknown provider ids (Req 10.5)', () => {
  it('disables the channel and names the unrecognized id', () => {
    const cfg = loadProviderConfig({
      NOTIFY_SMS_PROVIDER: 'msg91',
      NOTIFY_EMAIL_PROVIDER: 'sendgrid',
    });
    expect(cfg.smsEnabled).toBe(false);
    expect(cfg.emailEnabled).toBe(false);
    expect(cfg.warnings.some((w) => w.includes('msg91'))).toBe(true);
    expect(cfg.warnings.some((w) => w.includes('sendgrid'))).toBe(true);
  });
});

describe('loadProviderConfig - fallback detection', () => {
  it('reports no SMS fallback when any Twilio variable is missing', () => {
    expect(loadProviderConfig({ TWILIO_SID: 'sid', TWILIO_AUTH_TOKEN: 'tok' }).smsFallbackConfigured)
      .toBe(false);
    expect(loadProviderConfig(FULL_TWILIO).smsFallbackConfigured).toBe(true);
  });

  it('reports no email fallback when any SMTP variable is missing', () => {
    expect(loadProviderConfig({ SMTP_HOST: 'h', SMTP_PORT: '587' }).emailFallbackConfigured)
      .toBe(false);
    expect(loadProviderConfig(FULL_SMTP).emailFallbackConfigured).toBe(true);
  });
});

describe('Feature: notification-system, Property 10: Config Safety', () => {
  const presence = () => fc.oneof(fc.constant(undefined), fc.constant(''), fc.constant('set'));

  it('never leaks a secret value into a warning, and disables any unusable channel', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(undefined, 'fast2sms', 'twilio', 'msg91', 'FAST2SMS', ''),
        fc.constantFrom(undefined, 'resend', 'nodemailer', 'sendgrid', ''),
        presence(), presence(), presence(), presence(),
        (smsId, emailId, f2s, resendKey, resendFrom, twilio) => {
          const env = {
            NOTIFY_SMS_PROVIDER: smsId,
            NOTIFY_EMAIL_PROVIDER: emailId,
            FAST2SMS_API_KEY: f2s === 'set' ? 'SECRET-fast2sms-api-key' : f2s,
            RESEND_API_KEY: resendKey === 'set' ? 'SECRET-resend-api-key' : resendKey,
            RESEND_FROM: resendFrom === 'set' ? 'temple@example.com' : resendFrom,
            ...(twilio === 'set' ? SECRET_TWILIO : {}),
          };

          const cfg = loadProviderConfig(env);

          // No warning may contain a secret VALUE.
          for (const warning of cfg.warnings) {
            for (const secret of SECRET_VALUES) {
              if (warning.includes(secret)) return false;
            }
          }

          // A channel with an unknown provider id must be disabled.
          const resolvedSms = (smsId || 'fast2sms').trim().toLowerCase();
          if (!['fast2sms', 'twilio'].includes(resolvedSms) && cfg.smsEnabled) return false;

          const resolvedEmail = (emailId || 'resend').trim().toLowerCase();
          if (!['resend', 'nodemailer'].includes(resolvedEmail) && cfg.emailEnabled) return false;

          // A disabled channel must always be accompanied by a warning.
          if (!cfg.smsEnabled && cfg.warnings.length === 0) return false;

          return true;
        },
      ),
      { numRuns: 400 },
    );
  });
});
