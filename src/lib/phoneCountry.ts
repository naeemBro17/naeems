export interface PhoneCountry {
  code: string; // ISO-like short code shown on the page, e.g. "BD"
  name: string;
  dial: string; // e.g. "+880"
}

export const PHONE_COUNTRIES: readonly PhoneCountry[] = [
  { code: 'BD', name: 'Bangladesh', dial: '+880' },
  { code: 'US', name: 'United States', dial: '+1' },
  { code: 'CA', name: 'Canada', dial: '+1' },
  { code: 'AU', name: 'Australia', dial: '+61' },
  { code: 'GB', name: 'United Kingdom', dial: '+44' },
  { code: 'FR', name: 'France', dial: '+33' },
  { code: 'JP', name: 'Japan', dial: '+81' },
  { code: 'IN', name: 'India', dial: '+91' },
  { code: 'AE', name: 'United Arab Emirates', dial: '+971' },
  { code: 'SA', name: 'Saudi Arabia', dial: '+966' },
  { code: 'MY', name: 'Malaysia', dial: '+60' },
  { code: 'SG', name: 'Singapore', dial: '+65' },
];

export const DEFAULT_PHONE_COUNTRY = 'BD';

export function phoneCountryByCode(code: string): PhoneCountry {
  return PHONE_COUNTRIES.find((c) => c.code === code) ?? PHONE_COUNTRIES[0];
}

/** True when the typed digits are a valid number for the chosen country.
 *  Bangladesh: 01[3-9] + 8 digits, with or without the leading 0 or 880
 *  (same rule the shop already uses). Others: 7 to 12 digits. */
export function isValidPhoneFor(countryCode: string, typed: string): boolean {
  const digits = typed.replace(/\D/g, '');
  if (countryCode === 'BD') {
    const d = digits.replace(/^880/, '').replace(/^0/, '');
    return /^1[3-9]\d{8}$/.test(d);
  }
  return digits.length >= 7 && digits.length <= 12;
}

/** The value saved on the order and in the address book. */
export function phoneForStorage(countryCode: string, typed: string): string {
  const digits = typed.replace(/\D/g, '');
  if (countryCode === 'BD') {
    const d = digits.replace(/^880/, '').replace(/^0/, '');
    return `0${d}`;
  }
  const c = phoneCountryByCode(countryCode);
  return `${c.dial}${digits.replace(/^0+/, '')}`;
}

/** Splits a saved number back into a country and the typed part. */
export function splitStoredPhone(stored: string): { country: string; typed: string } {
  const s = stored.replace(/[\s-]/g, '');
  if (s.startsWith('+')) {
    const byLongest = [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);
    const hit = byLongest.find((c) => s.startsWith(c.dial));
    if (hit && hit.code !== 'BD') return { country: hit.code, typed: s.slice(hit.dial.length) };
    if (hit && hit.code === 'BD') return { country: 'BD', typed: `0${s.slice(hit.dial.length)}` };
  }
  return { country: 'BD', typed: s };
}

/** "+880 1712 345678" style text for an address card. */
export function prettyStoredPhone(stored: string): string {
  const { country, typed } = splitStoredPhone(stored);
  const c = phoneCountryByCode(country);
  const d = typed.replace(/\D/g, '');
  if (country === 'BD') {
    const n = d.replace(/^0/, '');
    return `${c.dial} ${n.slice(0, 4)} ${n.slice(4)}`.trim();
  }
  return `${c.dial} ${d}`;
}
