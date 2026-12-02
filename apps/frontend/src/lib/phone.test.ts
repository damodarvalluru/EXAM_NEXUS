import { describe, expect, it } from 'vitest';
import { COUNTRY_OPTIONS, countryDialCode, normaliseMobile, toE164 } from './phone';

describe('phone helpers', () => {
  it('exposes every country calling code, including shared dialling codes', () => {
    expect(COUNTRY_OPTIONS.length).toBeGreaterThan(200);
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'IN')?.dialCode).toBe('+91');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'US')?.dialCode).toBe('+1');
    expect(COUNTRY_OPTIONS.find((option) => option.code === 'GB')?.dialCode).toBe('+44');
    expect(new Set(COUNTRY_OPTIONS.map((option) => option.code)).size).toBe(COUNTRY_OPTIONS.length);
  });

  it('combines the selected country code with national numbers', () => {
    expect(toE164('IN', '99129 88310')).toBe('+919912988310');
    expect(toE164('GB', '07911 123456')).toBe('+447911123456');
    expect(countryDialCode('IN')).toBe('+91');
  });

  it('keeps already-international values and validates plausibility', () => {
    expect(toE164('US', '+1 (555) 123-4567')).toBe('+15551234567');
    expect(toE164('US', '0015551234567')).toBe('+15551234567');
    expect(normaliseMobile('IN', '99129 88310')).toBe('+919912988310');
    expect(normaliseMobile('IN', '123')).toBeNull();
    expect(normaliseMobile('IN', 'not-a-number')).toBeNull();
  });
});
