import { describe, expect, it } from 'vitest';
import {
  axisMoney,
  bestMonth,
  bestSellers,
  canGoBack,
  chartYear,
  expenseRatio,
  homeRanges,
  initials,
  monthBars,
  moneyNowRows,
  niceCeil,
  orderWhen,
  perHundred,
  yearRange,
} from './homeDash';
import type { MoneyPosition } from './money/types';
import type { ProductUnit, ProfitLossReport, SoldProduct } from './reports/types';

const TODAY = '2026-12-05'; // a Saturday

describe('Batch 75.1 homeRanges', () => {
  it('this month: 1st to today vs the same days of last month', () => {
    const r = homeRanges('month', 0, TODAY);
    expect(r.current).toEqual({ from: '2026-12-01', to: '2026-12-05' });
    expect(r.previous).toEqual({ from: '2026-11-01', to: '2026-11-05' });
    expect(r.label).toBe('December 2026');
    expect(r.compareText).toBe('Compared with the same days of November');
    expect(r.isCurrent).toBe(true);
  });

  it('a past month is whole and compared with the whole month before', () => {
    const r = homeRanges('month', -1, TODAY);
    expect(r.current).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(r.previous).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(r.label).toBe('November 2026');
    expect(r.compareText).toBe('Compared with October');
  });

  it('crosses the year and February correctly', () => {
    expect(homeRanges('month', -12, TODAY).current).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    const jan = homeRanges('month', 0, '2027-01-15');
    expect(jan.previous).toEqual({ from: '2026-12-01', to: '2026-12-15' });
    const mar31 = homeRanges('month', 0, '2026-03-31');
    expect(mar31.previous).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('weeks start on Saturday', () => {
    const r = homeRanges('week', 0, TODAY);
    expect(r.current).toEqual({ from: '2026-12-05', to: '2026-12-05' });
    expect(r.previous).toEqual({ from: '2026-11-28', to: '2026-11-28' });
    const mid = homeRanges('week', 0, '2026-12-09');
    expect(mid.current).toEqual({ from: '2026-12-05', to: '2026-12-09' });
    expect(mid.previous).toEqual({ from: '2026-11-28', to: '2026-12-02' });
    const past = homeRanges('week', -1, TODAY);
    expect(past.current).toEqual({ from: '2026-11-28', to: '2026-12-04' });
    expect(past.previous).toEqual({ from: '2026-11-21', to: '2026-11-27' });
    expect(past.label).toBe('28 Nov - 4 Dec 2026');
  });

  it('years: so far vs the same days last year; past years whole', () => {
    const r = homeRanges('year', 0, TODAY);
    expect(r.current).toEqual({ from: '2026-01-01', to: '2026-12-05' });
    expect(r.previous).toEqual({ from: '2025-01-01', to: '2025-12-05' });
    const past = homeRanges('year', -1, TODAY);
    expect(past.current).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(past.compareText).toBe('Compared with 2024');
    expect(homeRanges('year', 0, '2028-02-29').previous?.to).toBe('2027-02-28');
  });

  it('the back arrow stops before 2024', () => {
    expect(canGoBack('year', -2, TODAY)).toBe(false);
    expect(canGoBack('year', -1, TODAY)).toBe(true);
    expect(canGoBack('month', 0, '2024-01-10')).toBe(false);
  });
});

describe('Batch 75.1 numbers', () => {
  it('expense ratio and per ৳100', () => {
    expect(expenseRatio(1450, 8579)).toBe(16.9);
    expect(perHundred(1450, 8579)).toBe(17);
    expect(expenseRatio(500, 0)).toBeNull();
    expect(perHundred(500, 0)).toBeNull();
  });

  it('money now: the accounts the Money page lists plus Steadfast, to the paisa', () => {
    const pos = {
      accounts: [
        { account_id: 'a', name: 'Bank', kind: 'bank', archived: false, balance: 31232.1 },
        { account_id: 'b', name: 'bKash', kind: 'mobile', archived: false, balance: 18950.2 },
        { account_id: 'c', name: 'Old', kind: 'cash', archived: true, balance: 0 },
        { account_id: 'd', name: 'Steadfast', kind: 'steadfast', archived: false, balance: 999 },
      ],
      with_steadfast: 13000.3,
    } as unknown as MoneyPosition;
    const now = moneyNowRows(pos);
    expect(now.rows.map((r) => r.name)).toEqual(['Bank', 'bKash', 'With Steadfast']);
    expect(now.total).toBe(63182.6);
  });

  it('month bars put each month in its place and mark future months', () => {
    const report = {
      from: '2026-01-01',
      to: '2026-03-10',
      parts: { sales: 300, expenses: 30, your_profit: 90 },
      months: [
        { month: '2026-01-01', sales: 100, expenses: 10, your_profit: 30 },
        { month: '2026-03-01', sales: 200, expenses: 20, your_profit: -5 },
      ],
    } as unknown as ProfitLossReport;
    const bars = monthBars(report, 2026, '2026-03-10');
    expect(bars).toHaveLength(12);
    expect(bars[0]).toMatchObject({ month: '2026-01', sales: 100, yourProfit: 30, future: false });
    expect(bars[1]).toMatchObject({ month: '2026-02', sales: 0, future: false });
    expect(bars[2]).toMatchObject({ sales: 200, yourProfit: -5 });
    expect(bars[3].future).toBe(true);
    expect(bestMonth(bars)?.month).toBe('2026-03');
  });

  it('a one-month range has no months: its parts are that month', () => {
    const report = { from: '2027-01-01', to: '2027-01-09', parts: { sales: 50, expenses: 5, your_profit: 9 }, months: [] } as unknown as ProfitLossReport;
    expect(monthBars(report, 2027, '2027-01-09')[0]).toMatchObject({ sales: 50, expenses: 5, yourProfit: 9 });
  });

  it('chart helpers', () => {
    expect(niceCeil(71000)).toBe(80000);
    expect(niceCeil(7300)).toBe(8000);
    expect(niceCeil(0)).toBe(1000);
    expect(axisMoney(80000)).toBe('৳80k');
    expect(axisMoney(1500)).toBe('৳1.5k');
    expect(axisMoney(-2000)).toBe('-৳2k');
    expect(chartYear({ from: '2026-12-26', to: '2027-01-01' })).toBe(2027);
    expect(yearRange(2026, TODAY)).toEqual({ from: '2026-01-01', to: '2026-12-05' });
    expect(yearRange(2025, TODAY)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });

  it('best sellers: packs, most sold first, old Kaarbar lines left out', () => {
    const sold = [
      { product_id: 'a', variant_id: null, label: 'A', units: 4, pack_size: 1, sales: 400, old: false },
      { product_id: 'b', variant_id: 'v', label: 'B', units: 60, pack_size: 10, sales: 900 },
      { product_id: 'c', variant_id: null, label: 'C', units: 99, pack_size: 1, sales: 9999, old: true },
      { product_id: 'd', variant_id: null, label: 'D', units: 4, pack_size: 1, sales: 800 },
    ] as unknown as SoldProduct[];
    const units = [{ product_id: 'b', variant_id: 'v', units_left: 25, pack_size: 10 }] as unknown as ProductUnit[];
    const rows = bestSellers(sold, units);
    expect(rows.map((r) => r.label)).toEqual(['B', 'D', 'A']);
    expect(rows[0]).toMatchObject({ sold: 6, left: 2 });
    expect(rows[1].left).toBeNull();
  });

  it('initials and order dates (Dhaka time)', () => {
    expect(initials('Tasnia Rahman')).toBe('TR');
    expect(initials('farhan')).toBe('F');
    expect(initials('  ')).toBe('?');
    const now = new Date('2026-12-05T10:00:00Z'); // 4:00 PM in Dhaka
    expect(orderWhen('2026-12-05T08:14:00Z', now)).toBe('Today, 2:14 PM');
    expect(orderWhen('2026-12-04T03:05:00Z', now)).toBe('Yesterday, 9:05 AM');
    expect(orderWhen('2026-12-02T06:00:00Z', now)).toBe('Wed 2 Dec');
  });
});
