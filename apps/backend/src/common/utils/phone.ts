import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

/** Every ITU country calling code, used to recognise legacy stored national numbers. */
export const CALLING_CODES = new Set(getCountries().map((country) => getCountryCallingCode(country)));
const VALID_COUNTRY_SET = new Set<string>(getCountries());

/**
 * Parses a mobile number with optional calling code (e.g. `+91`, `91`) or
 * ISO-3166 alpha-2 region code (e.g. `IN`, `GB`) and returns canonical E.164.
 * Preserves international `+` / `00` numbers and allows staged/test ranges via `isPossible()`.
 */
export function normaliseMobileNumber(
  value: string | null | undefined,
  countryCode?: string | null,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  // Explicit international prefix (+... or 00...)
  if (trimmed.startsWith('+') || digits.startsWith('00')) {
    const intl = trimmed.startsWith('+') ? `+${digits}` : `+${digits.slice(2)}`;
    if (intl.length < 8 || intl.length > 16) return null;
    const parsed = parsePhoneNumberFromString(intl);
    if (!parsed || !parsed.isPossible()) return null;
    return parsed.number;
  }

  const rawCode = countryCode?.trim() ?? '';
  if (!rawCode) {
    // No country code given and no leading + -> cannot reliably infer country unless valid E.164 already
    return null;
  }

  // Case 1: ISO region code passed (e.g. 'IN', 'IT', 'GB')
  const upperIso = rawCode.toUpperCase();
  if (VALID_COUNTRY_SET.has(upperIso)) {
    const parsed = parsePhoneNumberFromString(trimmed, upperIso as CountryCode);
    if (parsed && parsed.isPossible()) return parsed.number;
    const dial = getCountryCallingCode(upperIso as CountryCode);
    const fallback = `+${dial}${digits.replace(/^0+/, '')}`;
    if (fallback.length >= 8 && fallback.length <= 16) {
      const fbParsed = parsePhoneNumberFromString(fallback);
      if (fbParsed && fbParsed.isPossible()) return fbParsed.number;
    }
    return null;
  }

  // Case 2: Numeric calling code passed (e.g. '+91', '91', '+1')
  const dialCode = rawCode.replace(/\D/g, '');
  if (!dialCode || !CALLING_CODES.has(dialCode)) return null;

  const matchingCountries = getCountries().filter((c) => getCountryCallingCode(c) === dialCode);
  for (const iso of matchingCountries) {
    const parsed = parsePhoneNumberFromString(trimmed, iso);
    if (parsed && parsed.isPossible()) return parsed.number;
  }

  const fallback = `+${dialCode}${digits.replace(/^0+/, '')}`;
  if (fallback.length < 8 || fallback.length > 16) return null;
  const fbParsed = parsePhoneNumberFromString(fallback);
  if (!fbParsed || !fbParsed.isPossible()) return null;
  return fbParsed.number;
}

/**
 * Validates and formats an already-international stored number into E.164.
 * Unlike guessing `+digits`, bare local numbers without a country prefix return null
 * instead of corrupting the country code.
 */
export function e164PhoneOnly(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return null;
  if (!trimmed.startsWith('+') && !trimmed.startsWith('00')) return null;
  return normaliseMobileNumber(trimmed);
}

/** Digits only, tolerating spaces, brackets, dashes and legacy leading zeros. */
export function mobileDigits(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '').replace(/^0+/, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/**
 * True when the stored value and canonical E.164 target denote the same subscriber.
 * Supports legacy rows saved without a calling code if the missing prefix is a real calling code.
 */
export function mobileNumberMatches(stored: string | null | undefined, normalizedE164: string): boolean {
  const storedNormalized = normaliseMobileNumber(stored);
  if (storedNormalized === normalizedE164) return true;

  const storedDigits = mobileDigits(stored);
  const targetDigits = normalizedE164.replace(/\D/g, '');
  if (!storedDigits) return false;
  if (storedDigits === targetDigits) return true;
  if (storedDigits.length < 8 || targetDigits.length <= storedDigits.length) return false;
  // A legacy row may omit the calling code, but the subscriber digits must
  // still be an exact suffix of the target. Checking only the prefix would let
  // any local number match any other number in the same country.
  if (!targetDigits.endsWith(storedDigits)) return false;

  const prefix = targetDigits.slice(0, targetDigits.length - storedDigits.length).replace(/^0+/, '');
  return CALLING_CODES.has(prefix);
}
