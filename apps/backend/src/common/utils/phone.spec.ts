import { getCountries, getCountryCallingCode } from 'libphonenumber-js';
import {
  CALLING_CODES,
  e164PhoneOnly,
  mobileDigits,
  mobileNumberMatches,
  normaliseMobileNumber,
} from './phone';

describe('normaliseMobileNumber', () => {
  it('keeps explicit international numbers in canonical E.164 form', () => {
    expect(normaliseMobileNumber('+1 (555) 123-4567')).toBe('+15551234567');
    expect(normaliseMobileNumber('+91 99129 88310')).toBe('+919912988310');
    expect(normaliseMobileNumber('0015551234567')).toBe('+15551234567');
    expect(normaliseMobileNumber('0091 99129 88310')).toBe('+919912988310');
  });

  it.each([
    ['IN', '99129 88310', '+919912988310'],
    ['GB', '07911 123456', '+447911123456'],
    ['US', '(555) 123-4567', '+15551234567'],
    ['AU', '0412 345 678', '+61412345678'],
    ['DE', '0151 23456789', '+4915123456789'],
    ['BR', '11 91234-5678', '+5511912345678'],
    ['ZA', '071 123 4567', '+27711234567'],
    ['JP', '090-1234-5678', '+819012345678'],
  ])('combines the %s region code with a national number', (region, national, expected) => {
    expect(normaliseMobileNumber(national, region)).toBe(expected);
  });

  it.each([
    ['+91', '99129 88310', '+919912988310'],
    ['91', '99129 88310', '+919912988310'],
    ['+1', '(555) 123-4567', '+15551234567'],
  ])('accepts numeric dialling code %s', (dialCode, national, expected) => {
    expect(normaliseMobileNumber(national, dialCode)).toBe(expected);
  });

  it('prefers an explicit international prefix over the selected country', () => {
    expect(normaliseMobileNumber('+91 99129 88310', 'US')).toBe('+919912988310');
  });

  it.each([
    [null, undefined],
    ['', 'IN'],
    ['   ', 'IN'],
    ['not-a-number', 'IN'],
    ['123', 'IN'],
    ['99129 88310', undefined],
    ['99129 88310', '+999'],
    ['99129 88310', 'ZZ'],
    ['+999123456789', undefined],
  ])('rejects invalid input %p with country code %p', (value, countryCode) => {
    expect(normaliseMobileNumber(value, countryCode)).toBeNull();
  });

  it('exposes every ITU calling code used for legacy matching', () => {
    expect(getCountries().length).toBeGreaterThan(200);
    expect(CALLING_CODES.size).toBeGreaterThan(200);
    expect(CALLING_CODES.has('1')).toBe(true);
    expect(CALLING_CODES.has('44')).toBe(true);
    expect(CALLING_CODES.has('91')).toBe(true);
    expect(CALLING_CODES.has('999')).toBe(false);
    for (const country of getCountries()) {
      expect(CALLING_CODES.has(getCountryCallingCode(country))).toBe(true);
    }
  });
});

describe('e164PhoneOnly', () => {
  it('formats international stored values and refuses national-only values', () => {
    expect(e164PhoneOnly('+91 99129 88310')).toBe('+919912988310');
    expect(e164PhoneOnly('0091 99129 88310')).toBe('+919912988310');
    expect(e164PhoneOnly('99129 88310')).toBeNull();
    expect(e164PhoneOnly('+999123456789')).toBeNull();
    expect(e164PhoneOnly(null)).toBeNull();
  });
});

describe('mobileDigits', () => {
  it('removes formatting and leading trunk zeros while keeping plausible lengths', () => {
    expect(mobileDigits('+1 (555) 123-4567')).toBe('15551234567');
    expect(mobileDigits('099129 88310')).toBe('9912988310');
    expect(mobileDigits('123')).toBeNull();
    expect(mobileDigits(null)).toBeNull();
  });
});

describe('mobileNumberMatches', () => {
  it('matches formatted and canonical forms of the same subscriber', () => {
    expect(mobileNumberMatches('+1 (555) 123-4567', '+15551234567')).toBe(true);
    expect(mobileNumberMatches('+919912988310', '+919912988310')).toBe(true);
  });

  it('matches legacy national numbers once the calling code is restored', () => {
    expect(mobileNumberMatches('555 123 4567', '+15551234567')).toBe(true);
    expect(mobileNumberMatches('099129 88310', '+919912988310')).toBe(true);
    expect(mobileNumberMatches('9912988310', '+919912988310')).toBe(true);
    expect(mobileNumberMatches('15551234567', '+15551234567')).toBe(true);
  });

  it('never matches a different subscriber in the same country', () => {
    expect(mobileNumberMatches('555 123 4567', '+15551234568')).toBe(false);
    expect(mobileNumberMatches('99129 88310', '+919912988311')).toBe(false);
    expect(mobileNumberMatches('+15551234567', '+15551234568')).toBe(false);
  });

  it('does not match a different subscriber that only shares a country prefix', () => {
    expect(mobileNumberMatches('555 123 4567', '+445559999999')).toBe(false);
    expect(mobileNumberMatches('99129 88310', '+15559999999')).toBe(false);
  });

  it('rejects unusable stored values', () => {
    expect(mobileNumberMatches(null, '+15551234567')).toBe(false);
    expect(mobileNumberMatches('', '+15551234567')).toBe(false);
    expect(mobileNumberMatches('not-a-number', '+15551234567')).toBe(false);
  });
});
