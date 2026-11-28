import { describe, expect, it } from 'vitest';
import { dhakaMonthKey, isValidMonthKey, monthLabel, orderMonthStats, shiftMonth } from './orderMonth';

describe('Fix 72.4: order month helpers', () => {
  it('counts the month in Bangladesh time', () => {
    expect(dhakaMonthKey('2026-10-31T19:30:00Z')).toBe('2026-11');
    expect(dhakaMonthKey('2026-10-31T17:59:00Z')).toBe('2026-10');
    expect(dhakaMonthKey(new Date('2026-11-29T08:00:00Z'))).toBe('2026-11');
  });

  it('moves across year ends', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-11', -13)).toBe('2025-10');
    expect(shiftMonth('2026-11', 0)).toBe('2026-11');
  });

  it('names the month', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthLabel('2027-01')).toBe('January 2027');
  });

  it('accepts only YYYY-MM', () => {
    expect(isValidMonthKey('2026-11')).toBe(true);
    expect(isValidMonthKey('2026-01')).toBe(true);
    expect(isValidMonthKey('2026-13')).toBe(false);
    expect(isValidMonthKey('2026-00')).toBe(false);
    expect(isValidMonthKey('2026-1')).toBe(false);
    expect(isValidMonthKey('all')).toBe(false);
    expect(isValidMonthKey('')).toBe(false);
    expect(isValidMonthKey(null)).toBe(false);
  });

  it('counts orders, sales and unpaid the way Reports and the Due chip do', () => {
    const orders = [
      { id: 'a', status: 'delivered' as const, total: 1000 },
      { id: 'b', status: 'pending' as const, total: 500 },
      { id: 'c', status: 'cancelled' as const, total: 900 },
      { id: 'd', status: 'returned' as const, total: 700 },
    ];
    const due = new Map([['b', 500]]);
    expect(orderMonthStats(orders, due)).toEqual({ orders: 3, sales: 1500, unpaid: 500 });
    expect(orderMonthStats([], due)).toEqual({ orders: 0, sales: 0, unpaid: 0 });
  });
});
