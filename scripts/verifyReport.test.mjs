import { describe, expect, it } from 'vitest';
import { shopReadsSummary, totalShopReads } from './verifyReport.mjs';

// Fix 73.1: npm run verify adds up the tests' "Supabase shop reads" lines.
describe('Fix 73.1: shop-read totals in the verify summary', () => {
  it('adds up every file line', () => {
    const log = [
      'Supabase shop reads: 4 from live, 30 from cache',
      'something else',
      'Supabase shop reads: 1 from live, 12 from cache  (home.spec.ts)',
    ].join('\n');
    expect(totalShopReads(log)).toEqual({ live: 5, cached: 42, files: 2 });
    expect(shopReadsSummary(totalShopReads(log))).toBe(' · Supabase shop reads: 5 live, 42 from cache');
  });

  it('says nothing when there were no reads', () => {
    expect(totalShopReads('')).toEqual({ live: 0, cached: 0, files: 0 });
    expect(shopReadsSummary({ live: 0, cached: 0, files: 0 })).toBe('');
  });
});
