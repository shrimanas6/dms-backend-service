// Feature: notification-system - Recipient_Classifier
//
// Covers every branch of the Requirement 1 precedence ladder, plus
// Property 1: Classification Totality & Determinism.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { classifyRecipient } from './classify.js';

describe('classifyRecipient - explicit country takes precedence (Req 1.1, 1.2)', () => {
  it('classifies an exact "India" as domestic', () => {
    expect(classifyRecipient({ country: 'India', phone: null })).toBe('domestic');
  });

  it('matches "India" case-insensitively and ignores surrounding whitespace', () => {
    for (const value of ['india', 'INDIA', 'InDiA', '  India  ', '\tindia\n']) {
      expect(classifyRecipient({ country: value, phone: null })).toBe('domestic');
    }
  });

  it('classifies any other non-empty country as international', () => {
    for (const value of ['United Kingdom', 'USA', 'Singapore', 'Indianapolis', 'Indi']) {
      expect(classifyRecipient({ country: value, phone: null })).toBe('international');
    }
  });

  it('lets an explicit country beat an India-looking phone number', () => {
    // The regression the old code had: a stored 10-digit number is NOT proof of
    // being in India once the devotee has told us where they actually are.
    expect(classifyRecipient({ country: 'United Kingdom', phone: '9876543210' }))
      .toBe('international');
    expect(classifyRecipient({ country: 'United Arab Emirates', phone: '+919876543210' }))
      .toBe('international');
  });
});

describe('classifyRecipient - phone fallback (Req 1.3 - 1.7)', () => {
  const noCountry = ['', '   ', null, undefined];

  it('treats a +91 dialing code as domestic', () => {
    for (const country of noCountry) {
      expect(classifyRecipient({ country, phone: '+919876543210' })).toBe('domestic');
    }
  });

  it('reads the dialing code through separators', () => {
    expect(classifyRecipient({ country: null, phone: '+91 98765-43210' })).toBe('domestic');
    expect(classifyRecipient({ country: null, phone: '+1 (555) 123-4567' })).toBe('international');
  });

  it('treats any other dialing code as international', () => {
    for (const phone of ['+14155551234', '+442071838750', '+971501234567', '+6591234567']) {
      expect(classifyRecipient({ country: null, phone })).toBe('international');
    }
  });

  it('treats a bare 10-digit number as domestic (legacy rows)', () => {
    expect(classifyRecipient({ country: null, phone: '9876543210' })).toBe('domestic');
    expect(classifyRecipient({ country: null, phone: '98765-43210' })).toBe('domestic');
    expect(classifyRecipient({ country: null, phone: '(98765) 43210' })).toBe('domestic');
  });

  it('treats a missing phone as international', () => {
    for (const phone of ['', '   ', null, undefined]) {
      expect(classifyRecipient({ country: null, phone })).toBe('international');
    }
  });

  it('treats a stored-but-malformed phone as international', () => {
    for (const phone of ['123', '98765432109876', 'not-a-number', '00919876543210']) {
      expect(classifyRecipient({ country: null, phone })).toBe('international');
    }
  });

  it('handles no arguments at all without throwing', () => {
    expect(classifyRecipient()).toBe('international');
    expect(classifyRecipient({})).toBe('international');
  });
});

describe('Feature: notification-system, Property 1: Classification Totality & Determinism', () => {
  // Generators deliberately include the nasty shapes: nulls, whitespace-only
  // strings, foreign codes, wrong-length numbers, and free-form junk.
  const countryArb = fc.oneof(
    fc.constantFrom('India', 'india', '  India ', 'United Kingdom', 'USA', '', '   '),
    fc.constant(null),
    fc.constant(undefined),
    fc.string(),
  );

  const phoneArb = fc.oneof(
    fc.stringMatching(/^[6-9][0-9]{9}$/),
    fc.stringMatching(/^\+91[6-9][0-9]{9}$/),
    fc.stringMatching(/^\+[1-9][0-9]{6,11}$/),
    fc.constantFrom('', '   ', '0', '123', 'abc'),
    fc.constant(null),
    fc.constant(undefined),
    fc.string(),
  );

  it('always returns exactly one of the two classifications', () => {
    fc.assert(
      fc.property(countryArb, phoneArb, (country, phone) => {
        const result = classifyRecipient({ country, phone });
        return result === 'domestic' || result === 'international';
      }),
      { numRuns: 500 },
    );
  });

  it('is deterministic for equal input', () => {
    fc.assert(
      fc.property(countryArb, phoneArb, (country, phone) => {
        const a = classifyRecipient({ country, phone });
        const b = classifyRecipient({ country, phone });
        return a === b;
      }),
      { numRuns: 500 },
    );
  });

  it('never throws', () => {
    fc.assert(
      fc.property(countryArb, phoneArb, (country, phone) => {
        classifyRecipient({ country, phone });
        return true;
      }),
      { numRuns: 500 },
    );
  });
});
