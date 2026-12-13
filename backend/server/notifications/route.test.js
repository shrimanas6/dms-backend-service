// Feature: notification-system - Channel_Router
//
// Covers Requirements 2.1-2.4 and 3.1-3.2, plus
// Property 2: International Never Gets SMS
// Property 3: Non-Deliverable Channel Is Skipped.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { routeChannels } from './route.js';

describe('routeChannels - domestic (Req 2.1 - 2.4)', () => {
  it('selects both channels when both are deliverable', () => {
    const { channels, skipped } = routeChannels('domestic', {
      smsDeliverable: true,
      emailDeliverable: true,
    });
    expect(channels).toEqual(['sms', 'email']);
    expect(skipped).toEqual([]);
  });

  it('skips SMS when SMS is not deliverable', () => {
    const { channels, skipped } = routeChannels('domestic', {
      smsDeliverable: false,
      emailDeliverable: true,
    });
    expect(channels).toEqual(['email']);
    expect(skipped).toEqual(['sms']);
  });

  it('skips email when email is not deliverable', () => {
    const { channels, skipped } = routeChannels('domestic', {
      smsDeliverable: true,
      emailDeliverable: false,
    });
    expect(channels).toEqual(['sms']);
    expect(skipped).toEqual(['email']);
  });

  it('selects nothing when neither channel is deliverable', () => {
    const { channels, skipped } = routeChannels('domestic', {
      smsDeliverable: false,
      emailDeliverable: false,
    });
    expect(channels).toEqual([]);
    expect(skipped).toEqual(['sms', 'email']);
  });
});

describe('routeChannels - international (Req 3.1, 3.2)', () => {
  it('excludes SMS even when SMS looks perfectly deliverable', () => {
    const { channels, skipped } = routeChannels('international', {
      smsDeliverable: true,
      emailDeliverable: true,
    });
    expect(channels).toEqual(['email']);
    expect(skipped).toEqual(['sms']);
  });

  it('selects nothing when email is not deliverable either', () => {
    const { channels, skipped } = routeChannels('international', {
      smsDeliverable: true,
      emailDeliverable: false,
    });
    expect(channels).toEqual([]);
    expect(skipped).toEqual(['sms', 'email']);
  });
});

describe('Feature: notification-system, Property 2: International Never Gets SMS', () => {
  it('never selects sms for an international recipient', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (smsDeliverable, emailDeliverable) => {
        const { channels, skipped } = routeChannels('international', {
          smsDeliverable,
          emailDeliverable,
        });
        return !channels.includes('sms') && skipped.includes('sms');
      }),
      { numRuns: 200 },
    );
  });
});

describe('Feature: notification-system, Property 3: Non-Deliverable Channel Is Skipped', () => {
  const classificationArb = fc.constantFrom('domestic', 'international');

  it('puts every channel in exactly one of channels or skipped', () => {
    fc.assert(
      fc.property(classificationArb, fc.boolean(), fc.boolean(), (cls, sms, email) => {
        const { channels, skipped } = routeChannels(cls, {
          smsDeliverable: sms,
          emailDeliverable: email,
        });
        const all = [...channels, ...skipped].sort();
        return (
          all.length === 2 &&
          all[0] === 'email' &&
          all[1] === 'sms' &&
          new Set(all).size === 2
        );
      }),
      { numRuns: 300 },
    );
  });

  it('never selects a channel that is not deliverable', () => {
    fc.assert(
      fc.property(classificationArb, fc.boolean(), fc.boolean(), (cls, sms, email) => {
        const { channels } = routeChannels(cls, {
          smsDeliverable: sms,
          emailDeliverable: email,
        });
        if (channels.includes('sms') && !sms) return false;
        if (channels.includes('email') && !email) return false;
        return true;
      }),
      { numRuns: 300 },
    );
  });
});
