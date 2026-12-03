import { describe, expect, it } from 'vitest';
import { barWidth, isMonth, monthLabel, monthRange, shiftMonth, type MonthProfitLine } from './monthProfit';

const line = (key: string, amount: number): MonthProfitLine => ({ key, label: key, hint: null, amount });

describe('Batch 73: monthly profit helpers', () => {
  it('gives the first and last day of a month', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02').to).toBe('2028-02-29');
    expect(monthRange('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('moves across years', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });

  it('names the month', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
  });

  it('accepts only real months', () => {
    expect(isMonth('2026-13')).toBe(false);
    expect(isMonth('2026-00')).toBe(false);
    expect(isMonth(null)).toBe(false);
    expect(isMonth('all')).toBe(false);
    expect(isMonth('2026-11')).toBe(true);
  });

  it('sizes the bars from the largest line', () => {
    const lines = [line('a', 50000), line('b', 100), line('c', 0)];
    expect(barWidth(50000, lines)).toBe(100);
    expect(barWidth(100, lines)).toBeGreaterThanOrEqual(2);
    expect(barWidth(-50000, lines)).toBe(100);
    expect(barWidth(0, [line('z', 0)])).toBe(0);
  });
});
