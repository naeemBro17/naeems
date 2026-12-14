import { describe, expect, it } from 'vitest';
import { screenTotalWarning } from './screenTotalCheck';

const taka = (n: number) => `৳${n.toLocaleString('en-US')}`;

describe('screenTotalWarning (Fix 91)', () => {
  it('says nothing when the saved total equals the screen total', () => {
    expect(screenTotalWarning(1860, 1860, taka)).toBeNull();
    expect(screenTotalWarning(1860.001, 1860, taka)).toBeNull();
  });

  it('says nothing when no screen total was kept (an order not made in this tab)', () => {
    expect(screenTotalWarning(2069, null, taka)).toBeNull();
  });

  it('warns with both totals when they differ (NM-10176)', () => {
    expect(screenTotalWarning(2069, 1860, taka)).toBe(
      'Saved total ৳2,069 differs from the screen total ৳1,860. Check the prices before sending the receipt.'
    );
  });
});
