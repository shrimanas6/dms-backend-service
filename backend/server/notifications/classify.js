/**
 * Recipient_Classifier
 *
 * Pure function that classifies a recipient as `'domestic'` (India) or
 * `'international'`, following the Requirement 1 precedence exactly:
 *
 *   1. Trim `country`. If non-empty and case-insensitively equals `India` -> domestic.
 *   2. If non-empty and not `India` -> international.
 *   3. Otherwise derive the Phone_Country_Code from `phone`:
 *        - `+91` -> domestic.
 *        - Any other present code -> international.
 *   4. No derivable code, phone is exactly 10 digits after stripping spaces,
 *      hyphens, and parentheses -> domestic.
 *   5. No phone stored -> international.
 *   6. Phone stored but not exactly 10 digits and no derivable code -> international.
 *
 * This is a pure function with no I/O.
 *
 * @param {{ country?: string | null, phone?: string | null }} input
 * @returns {'domestic' | 'international'}
 */
export function classifyRecipient({ country, phone } = {}) {
  // Step 1 & 2: explicit Country_Value takes precedence.
  const trimmedCountry = typeof country === 'string' ? country.trim() : '';
  if (trimmedCountry !== '') {
    return trimmedCountry.toLowerCase() === 'india' ? 'domestic' : 'international';
  }

  // Steps 3-6: fall back to the phone number.
  const rawPhone = typeof phone === 'string' ? phone.trim() : '';

  // Step 5: no phone stored -> international.
  if (rawPhone === '') {
    return 'international';
  }

  // Step 3: derive Phone_Country_Code from an explicit `+` prefix.
  if (rawPhone.startsWith('+')) {
    // Strip formatting characters (spaces, hyphens, parentheses) from the
    // digits following the `+` to read the country code.
    const digits = rawPhone.slice(1).replace(/[\s\-()]/g, '');
    if (digits.startsWith('91')) {
      return 'domestic';
    }
    // Any other present country code -> international.
    return 'international';
  }

  // Step 4 & 6: no derivable code. Check for a bare 10-digit number.
  const normalized = rawPhone.replace(/[\s\-()]/g, '');
  if (/^\d{10}$/.test(normalized)) {
    return 'domestic';
  }

  // Phone stored but not exactly 10 digits and no derivable code -> international.
  return 'international';
}
