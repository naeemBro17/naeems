import { describe, expect, it } from 'vitest';
import { categoryTotals, cutTips, fairPair, inMonth, shiftMonth, sumOf, yearBars, type ExpenseEntry } from './expenseInsights';
import { moneyText } from './format';

// Fix 155: the numbers of Money → Expenses.

let n = 0;
function e(date: string, name: string, amount: number): ExpenseEntry {
  n += 1;
  return { key: `k${n}`, movementId: `m${n}`, date, category: name.toLowerCase(), name, amount, sub: '', hasBill: false };
}

describe('shiftMonth', () => {
  it('moves across years both ways', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', -3)).toBe('2026-09');
  });
});

describe('fairPair', () => {
  it('December so far against the same days of November: ৳7,744 more', () => {
    const list = [
      e('2026-12-02', 'Materials', 5560),
      e('2026-12-20', 'Shipping', 10000),
      e('2026-12-28', 'Rent', 9000), // after today: not in "so far"
      e('2026-11-03', 'Materials', 3816),
      e('2026-11-27', 'Shipping', 4000),
      e('2026-11-28', 'Shipping', 2500), // after the same day: not compared
    ];
    const pair = fairPair(list, '2026-12', '2026-12-27');
    expect(pair).not.toBeNull();
    expect(pair?.sameDays).toBe(true);
    expect(sumOf(pair?.now ?? [])).toBe(15560);
    expect(sumOf(pair?.before ?? [])).toBe(7816);
    expect(moneyText(sumOf(pair?.now ?? []) - sumOf(pair?.before ?? []))).toBe('৳7,744');
  });

  it('a past month is compared whole with the whole month before', () => {
    const list = [e('2026-11-30', 'Food', 300), e('2026-11-01', 'Food', 200), e('2026-10-31', 'Food', 700)];
    const pair = fairPair(list, '2026-11', '2026-12-27');
    expect(pair?.sameDays).toBe(false);
    expect(sumOf(pair?.now ?? [])).toBe(500);
    expect(sumOf(pair?.before ?? [])).toBe(700);
  });

  it('January against the same days of December (across the year)', () => {
    const list = [e('2027-01-05', 'Food', 100), e('2026-12-10', 'Food', 400), e('2026-12-11', 'Food', 900)];
    const pair = fairPair(list, '2027-01', '2027-01-10');
    expect(sumOf(pair?.now ?? [])).toBe(100);
    expect(sumOf(pair?.before ?? [])).toBe(400);
  });

  it('a month ahead has nothing to compare', () => {
    expect(fairPair([e('2027-01-05', 'Rent', 9000)], '2027-01', '2026-12-27')).toBeNull();
  });

  it('day 31 against a 30-day month takes the whole month before', () => {
    const list = [e('2026-12-31', 'Food', 100), e('2026-11-30', 'Food', 250), e('2026-11-01', 'Food', 50)];
    const pair = fairPair(list, '2026-12', '2026-12-31');
    expect(sumOf(pair?.before ?? [])).toBe(300);
    const march = fairPair([e('2027-02-28', 'Food', 80)], '2027-03', '2027-03-31');
    expect(sumOf(march?.before ?? [])).toBe(80);
  });
});

describe('categoryTotals', () => {
  it('biggest first, whole percents, paisa kept exact', () => {
    const list = [e('2026-12-01', 'Food', 100.1), e('2026-12-02', 'Food', 200.2), e('2026-12-03', 'Ads', 700)];
    const totals = categoryTotals(list);
    expect(totals.map((t) => t.name)).toEqual(['Ads', 'Food']);
    expect(totals[1].amount).toBe(300.3);
    expect(totals.map((t) => t.percent)).toEqual([70, 30]);
    expect(categoryTotals([])).toEqual([]);
  });
});

describe('yearBars', () => {
  it('12 months, plus a month of next year that already holds an entry', () => {
    const list = [e('2026-03-01', 'Food', 100), e('2027-01-05', 'Rent', 9000)];
    const bars = yearBars(list, '2026', '2026-12-27');
    expect(bars).toHaveLength(13);
    expect(bars[12]).toEqual({ month: '2027-01', amount: 9000 });
    expect(bars[2].amount).toBe(100);
  });

  it('no extra month when next year has nothing yet, or for a past year', () => {
    expect(yearBars([e('2026-03-01', 'Food', 100)], '2026', '2026-12-27')).toHaveLength(12);
    expect(yearBars([e('2026-01-05', 'Rent', 9000)], '2025', '2026-12-27')).toHaveLength(12);
  });
});

describe('cutTips', () => {
  const today = '2026-12-27';
  const tips = (list: ExpenseEntry[]) => cutTips(list, '2026-12', today, moneyText, 'November');

  it('two subscription bills', () => {
    const t = tips([e('2026-12-01', 'Subscriptions (Ai / Services)', 2000), e('2026-12-15', 'Subscriptions (Ai / Services)', 3000)]);
    expect(t).toHaveLength(1);
    expect(t[0].text).toBe('2 bills in 14 days. Do you need them all?');
  });

  it('paid three times', () => {
    const t = tips([e('2026-12-01', 'Materials', 500), e('2026-12-01', 'Materials', 500), e('2026-12-01', 'Materials', 500)]);
    expect(t[0].text).toBe('Paid 3 times in 1 day. One bigger buy may cost less.');
  });

  it('clearly more than the same days before (৳500 and 25%)', () => {
    const t = tips([e('2026-12-10', 'Shipping', 3000), e('2026-11-10', 'Shipping', 2000)]);
    expect(t[0].text).toBe('৳1,000 more than the same days of November. Check what changed.');
    // ৳400 more is not enough; 10% more is not enough.
    expect(tips([e('2026-12-10', 'Shipping', 2400), e('2026-11-10', 'Shipping', 2000)])).toEqual([]);
    expect(tips([e('2026-12-10', 'Shipping', 11000), e('2026-11-10', 'Shipping', 10000)])).toEqual([]);
  });

  it('a past month says "than November", not "the same days"', () => {
    const t = cutTips([e('2026-11-10', 'Shipping', 3000), e('2026-10-10', 'Shipping', 2000)], '2026-11', today, moneyText, 'October');
    expect(t[0].text).toBe('৳1,000 more than October. Check what changed.');
  });

  it('new this month (৳1,000 or more, nothing in the 3 months before)', () => {
    const list = [e('2026-12-05', 'Ads', 1500), e('2026-10-05', 'Food', 100)];
    expect(tips(list)[0].text).toBe('New this month. Keep it only if it helps sales.');
    expect(tips([e('2026-12-05', 'Ads', 900), e('2026-10-05', 'Food', 100)])).toEqual([]);
    // No history at all: nothing is "new".
    expect(tips([e('2026-12-05', 'Ads', 1500)])).toEqual([]);
  });

  it('at most three, biggest first', () => {
    const list = ['A', 'B', 'C', 'D'].flatMap((x, i) => [1, 2, 3].map((d) => e(`2026-12-0${d}`, `Cat ${x}`, 100 * (i + 1))));
    expect(tips(list).map((t) => t.name)).toEqual(['Cat D', 'Cat C', 'Cat B']);
  });

  it('Salaries, Bonus, Rent and Owner use are never a cut', () => {
    const names = ['Salaries', 'Bonus', 'Rent', 'Owner use (products)'];
    const list = names.flatMap((x) => [
      e('2026-12-01', x, 5000),
      e('2026-12-02', x, 5000),
      e('2026-12-03', x, 5000),
      e('2026-11-01', x, 100),
    ]);
    expect(tips(list)).toEqual([]);
    // "Rentals" is not Rent.
    expect(tips([1, 2, 3].map((d) => e(`2026-12-0${d}`, 'Rentals', 100)))).toHaveLength(1);
  });
});

describe('inMonth', () => {
  it('keeps only that month', () => {
    expect(inMonth([e('2026-12-31', 'Food', 1), e('2027-01-01', 'Food', 2)], '2026-12')).toHaveLength(1);
  });
});
