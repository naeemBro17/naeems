import { describe, expect, it } from 'vitest';
import { isValidPhoneFor, phoneForStorage, prettyStoredPhone, splitStoredPhone } from './phoneCountry';

describe('Fix 149: phone numbers with a country code', () => {
  it('stores every way of typing a Bangladesh number as 01XXXXXXXXX', () => {
    for (const typed of ['01712345678', '1712345678', '+8801712345678', '8801712345678', '017 1234-5678']) {
      expect(isValidPhoneFor('BD', typed), typed).toBe(true);
      expect(phoneForStorage('BD', typed), typed).toBe('01712345678');
    }
  });

  it('refuses a Bangladesh number that is not a mobile number', () => {
    expect(isValidPhoneFor('BD', '01212345678')).toBe(false);
    expect(isValidPhoneFor('BD', '0171234567')).toBe(false);
    expect(isValidPhoneFor('BD', '')).toBe(false);
  });

  it('stores a foreign number as +<code><digits>', () => {
    expect(isValidPhoneFor('US', '4155551234')).toBe(true);
    expect(phoneForStorage('US', '4155551234')).toBe('+14155551234');
    expect(phoneForStorage('US', '(415) 555-1234')).toBe('+14155551234');
    expect(phoneForStorage('GB', '07911123456')).toBe('+447911123456');
  });

  it('Canada and the United States share +1 (splitting gives the first one, that is fine)', () => {
    expect(phoneForStorage('CA', '6045551234')).toBe('+16045551234');
    expect(splitStoredPhone('+16045551234').country).toBe('US');
  });

  it('refuses a foreign number that is too short or too long', () => {
    expect(isValidPhoneFor('US', '123456')).toBe(false);
    expect(isValidPhoneFor('US', '1234567')).toBe(true);
    expect(isValidPhoneFor('US', '123456789012')).toBe(true);
    expect(isValidPhoneFor('US', '1234567890123')).toBe(false);
  });

  it('splits a saved number back into the country and the typed part', () => {
    expect(splitStoredPhone('+14155551234')).toEqual({ country: 'US', typed: '4155551234' });
    expect(splitStoredPhone('01712345678')).toEqual({ country: 'BD', typed: '01712345678' });
    expect(splitStoredPhone('+8801712345678')).toEqual({ country: 'BD', typed: '01712345678' });
    expect(splitStoredPhone('+971501234567')).toEqual({ country: 'AE', typed: '501234567' });
  });

  it('shows a saved number in a readable way on an address card', () => {
    expect(prettyStoredPhone('01712345678')).toBe('+880 1712 345678');
    expect(prettyStoredPhone('+14155551234')).toBe('+1 4155551234');
  });
});
