import { describe, expect, it } from 'vitest';
import {
  COUNTRY_OPTIONS,
  DEFAULT_COUNTRY,
  countryDialCode,
  detectCountry,
  normaliseMobile,
  splitPhoneNumber,
  toE164,
} from './phone';

describe('phone helpers', () => {
  it('exposes every country calling code, including shared dialling codes', () => {
    expect(COUNTRY_OPTIONS.length).toBeGreaterThan(200);
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'IN')?.dialCode).toBe('+91');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'US')?.dialCode).toBe('+1');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'CA')?.dialCode).toBe('+1');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'GB')?.dialCode).toBe('+44');
    expect(new Set(COUNTRY_OPTIONS.map((option) => option.code)).size).toBe(COUNTRY_OPTIONS.length);
    // Territories and countries that share a calling code stay separately selectable.
    expect(COUNTRY_OPTIONS.filter((option) => option.dialCode === '+1').length).toBeGreaterThan(1);
    expect(COUNTRY_OPTIONS.filter((option) => option.dialCode === '+44').length).toBeGreaterThan(1);
  });

  it('renders a readable label for every option and sorts by display name', () => {
    for (const option of COUNTRY_OPTIONS) {
      expect(option.name.length).toBeGreaterThan(0);
      expect(option.label).toBe(`${option.name} (${option.dialCode})`);
      expect(option.dialCode).toMatch(/^\+\d{1,4}$/);
    }
    const names = COUNTRY_OPTIONS.map((option) => option.name);
    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'IN')?.label).toBe('India (+91)');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'US')?.label).toBe('United States (+1)');
  });

  it('combines the selected country code with national numbers', () => {
    expect(toE164('IN', '99129 88310')).toBe('+919912988310');
    expect(toE164('GB', '07911 123456')).toBe('+447911123456');
    expect(toE164('AU', '0412 345 678')).toBe('+61412345678');
    expect(toE164('DE', '0151 23456789')).toBe('+4915123456789');
    expect(countryDialCode('IN')).toBe('+91');
    expect(countryDialCode('US')).toBe('+1');
  });

  it('keeps already-international values and validates plausibility', () => {
    expect(toE164('US', '+1 (555) 123-4567')).toBe('+15551234567');
    expect(toE164('US', '0015551234567')).toBe('+15551234567');
    expect(toE164('IN', '+91 99129 88310')).toBe('+919912988310');
    expect(normaliseMobile('IN', '99129 88310')).toBe('+919912988310');
    expect(normaliseMobile('IN', '123')).toBeNull();
    expect(normaliseMobile('IN', 'not-a-number')).toBeNull();
    expect(normaliseMobile('IN', '+999123456789')).toBeNull();
    expect(normaliseMobile('US', '123')).toBeNull();
  });

  it('normalises a local number for any displayable region', () => {
    expect(normaliseMobile('ZA', '071 123 4567')).toBe('+27711234567');
    expect(normaliseMobile('BR', '11 91234-5678')).toBe('+5511912345678');
    expect(normaliseMobile('JP', '090-1234-5678')).toBe('+819012345678');
  });

  it('splits stored E.164 values back into a country and national number', () => {
    expect(splitPhoneNumber('+919912988310')).toEqual({
      country: 'IN',
      nationalNumber: '9912988310',
    });
    expect(splitPhoneNumber('+919912988310', 'US')).toEqual({
      country: 'IN',
      nationalNumber: '9912988310',
    });
    expect(splitPhoneNumber('', 'GB')).toEqual({ country: 'GB', nationalNumber: '' });
    expect(splitPhoneNumber(null, 'ZA')).toEqual({ country: 'ZA', nationalNumber: '' });
    expect(splitPhoneNumber('not a number', 'AU')).toEqual({
      country: 'AU',
      nationalNumber: 'not a number',
    });
  });

  it('falls back to a valid country when the browser locale is unavailable', () => {
    expect(COUNTRY_OPTIONS.some((option) => option.code === DEFAULT_COUNTRY)).toBe(true);
    expect(COUNTRY_OPTIONS.some((option) => option.code === detectCountry())).toBe(true);
  });
});
