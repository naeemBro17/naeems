import { describe, expect, it } from 'vitest';
import { customProblem, customRanges, HOME_QUICKS, quickCustom } from './homeDash';
import { daysBetween } from './reports/periods';

const TODAY = '2026-12-29';

describe('Fix 166: Custom dates on Home', () => {
  it('daysBetween counts the difference (today to today = 0)', () => {
    expect(daysBetween(TODAY, TODAY)).toBe(0);
    expect(daysBetween('2026-12-01', TODAY)).toBe(28);
  });

  it('the six quick buttons, in order', () => {
    expect(HOME_QUICKS.map((q) => q.label)).toEqual(['All time', 'Today', 'Yesterday', 'Last 7 days', 'Last 30 days', 'Last 90 days']);
  });

  it('quick buttons give the right dates', () => {
    expect(quickCustom('all', TODAY)).toEqual({ from: '2024-01-01', to: TODAY, allTime: true });
    expect(quickCustom('today', TODAY)).toEqual({ from: TODAY, to: TODAY, allTime: false });
    expect(quickCustom('yesterday', TODAY)).toEqual({ from: '2026-12-28', to: '2026-12-28', allTime: false });
    expect(quickCustom('last7', TODAY)).toEqual({ from: '2026-12-23', to: TODAY, allTime: false });
    expect(quickCustom('last30', TODAY)).toEqual({ from: '2026-11-30', to: TODAY, allTime: false });
    expect(quickCustom('last90', TODAY)).toEqual({ from: '2026-10-01', to: TODAY, allTime: false });
  });

  it('typed dates: each problem has its own message', () => {
    expect(customProblem('', TODAY, TODAY)).toBe('Pick both dates.');
    expect(customProblem('2026-12-10', '', TODAY)).toBe('Pick both dates.');
    expect(customProblem('2026-12-10', '2026-12-01', TODAY)).toBe('The From date must be before the To date.');
    expect(customProblem('2026-12-01', '2026-12-30', TODAY)).toBe('The To date can’t be after today.');
    expect(customProblem('2023-12-31', '2026-12-01', TODAY)).toBe('The shop has no sales before 2024.');
    expect(customProblem('2026-11-01', TODAY, TODAY)).toBeNull();
    expect(customProblem(TODAY, TODAY, TODAY)).toBeNull();
  });

  it('All time: nothing to compare with', () => {
    const r = customRanges(quickCustom('all', TODAY));
    expect(r.current).toEqual({ from: '2024-01-01', to: TODAY });
    expect(r.previous).toBeNull();
    expect(r.label).toBe('All time');
    expect(r.compareText).toBe('');
  });

  it('dates: compared with the same number of days just before', () => {
    const r = customRanges({ from: '2026-11-01', to: TODAY, allTime: false });
    expect(r.previous).toEqual({ from: '2026-09-03', to: '2026-10-31' });
    expect(r.label).toBe('1 Nov - 29 Dec 2026');
    expect(r.compareText).toBe('Compared with the 59 days before');
  });

  it('one day, and dates across two years', () => {
    const one = customRanges(quickCustom('yesterday', TODAY));
    expect(one.label).toBe('28 Dec 2026');
    expect(one.previous).toEqual({ from: '2026-12-27', to: '2026-12-27' });
    expect(one.compareText).toBe('Compared with the day before');
    expect(customRanges({ from: '2025-12-20', to: '2026-01-05', allTime: false }).label).toBe('20 Dec 2025 - 5 Jan 2026');
  });

  it('no comparison when the days before would start before 2024', () => {
    const r = customRanges({ from: '2024-01-10', to: '2024-03-01', allTime: false });
    expect(r.previous).toBeNull();
    expect(r.compareText).toBe('');
  });
});
