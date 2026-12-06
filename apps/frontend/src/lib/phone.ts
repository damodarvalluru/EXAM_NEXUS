import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js';

export interface CountryOption {
  code: CountryCode;
  name: string;
  dialCode: string;
  label: string;
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

/**
 * Every country/territory supported by the phone-number metadata, sorted by
 * display name. Territories that share a calling code remain separately
 * selectable so users never have to guess which entry to pick.
 */
export const COUNTRY_OPTIONS: CountryOption[] = getCountries()
  .map((code) => {
    const dialCode = `+${getCountryCallingCode(code)}`;
    const name = regionNames.of(code) ?? code;
    return { code, name, dialCode, label: `${name} (${dialCode})` };
  })
  .sort((left, right) => left.name.localeCompare(right.name));

export const DEFAULT_COUNTRY: CountryCode = 'US';

export function detectCountry(): CountryCode {
  try {
    const locale = new Intl.Locale(navigator.language);
    const region = locale.region as CountryCode | undefined;
    if (region && getCountries().includes(region)) return region;
  } catch {
    // Browsers without Intl.Locale or an unknown region fall back below.
  }
  return DEFAULT_COUNTRY;
}

/**
 * Combines the selected country with the typed value into E.164. A value that
 * already starts with `+` (or `00`) is treated as fully international so
 * pasted numbers and the existing e2e fixtures keep working unchanged.
 */
export function toE164(country: CountryCode, input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (trimmed.startsWith('+')) {
    return `+${digits}`;
  }
  if (digits.startsWith('00')) {
    return `+${digits.slice(2)}`;
  }

  const parsedNational = parsePhoneNumberFromString(trimmed, country);
  if (parsedNational && parsedNational.isPossible()) {
    return parsedNational.number;
  }

  const cleanNational = digits.replace(/^0+/, '');
  return `+${getCountryCallingCode(country)}${cleanNational}`;
}

/** Returns canonical E.164 only when the country code and length are plausible. */
export function normaliseMobile(country: CountryCode, input: string): string | null {
  const candidate = toE164(country, input);
  if (!candidate) return null;
  const parsed = parsePhoneNumberFromString(candidate);
  // `isPossible` checks the calling code and national length while still
  // allowing reserved test ranges used by staging and automated tests.
  if (!parsed || !parsed.isPossible()) return null;
  return parsed.number;
}

export function countryDialCode(country: CountryCode): string {
  return `+${getCountryCallingCode(country)}`;
}

/** Splits an existing phone string back into country ISO code and national number for editing. */
export function splitPhoneNumber(
  stored: string | null | undefined,
  fallbackCountry: CountryCode = detectCountry(),
): { country: CountryCode; nationalNumber: string } {
  const trimmed = stored?.trim() ?? '';
  if (!trimmed) return { country: fallbackCountry, nationalNumber: '' };
  const parsed = parsePhoneNumberFromString(trimmed);
  if (parsed) {
    return {
      country: parsed.country ?? fallbackCountry,
      nationalNumber: parsed.nationalNumber,
    };
  }
  return { country: fallbackCountry, nationalNumber: trimmed };
}
