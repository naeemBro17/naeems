import { describe, expect, it } from 'vitest';
import { lotCodesLabel, shortDhakaDate, stockLabel } from './searchFormat';
import { EMPTY_SEARCH, lotPath, searchResultCount } from './universalSearch';

describe('Fix 74.6 helpers', () => {
  it('joins lot codes, or gives null when there are none', () => {
    expect(lotCodesLabel(['L-0042'])).toBe('L-0042');
    expect(lotCodesLabel(['L-0042', 'L-0051'])).toBe('L-0042, L-0051');
    expect(lotCodesLabel([])).toBeNull();
    expect(lotCodesLabel(null)).toBeNull();
    expect(lotCodesLabel(undefined)).toBeNull();
  });

  it('formats a short Dhaka date', () => {
    expect(shortDhakaDate('2026-11-28T10:00:00Z')).toBe('28 Nov');
    expect(shortDhakaDate('2026-11-28T10:00:00Z', true)).toBe('28 Nov 2026');
    // 20:30 UTC on 27 Nov is already 28 Nov in Dhaka
    expect(shortDhakaDate('2026-11-27T20:30:00Z')).toBe('28 Nov');
  });

  it('labels stock plainly', () => {
    expect(stockLabel(null)).toBe('');
    expect(stockLabel(0)).toBe('Out of stock');
    expect(stockLabel(-2)).toBe('Out of stock');
    expect(stockLabel(4)).toBe('4 in stock');
  });

  it('counts results and builds the lot link', () => {
    expect(searchResultCount(EMPTY_SEARCH)).toBe(0);
    expect(lotPath('abc')).toBe('/admin?tab=inventory&inv=lot&lot=abc');
  });
});
