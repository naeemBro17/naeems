import { describe, expect, it } from 'vitest';
import type { MoneyAccount } from './money/types';
import { classifyExpenses, expenseImportRows, type ExpenseRow } from './kaarbar/parse';
import { addDays, advanceSaveError, expenseDateProblem, expenseMonths, isAhead, latestExpenseDate, NEEDS_DB_UPDATE } from './money/advance';

/* Fix 154 — expenses paid in advance (dated up to 60 days ahead). */

const CASH: MoneyAccount = { id: 'acc-cash', name: 'Cash', kind: 'cash', payment_method: 'cash', sort_order: 1, archived: false };
const TODAY = '2026-12-27';
const CTX = { startDate: '2026-11-13', today: TODAY, lockedMonths: new Set<string>(), billNos: new Set<string>(), accounts: [CASH], advanceDays: 60 };

function row(n: number, date: string, category = 'Salaries'): ExpenseRow {
  return { n, date, dateText: date, billNo: String(100 + n), type: 'Expense', category, mode: 'Cash', amount: 500, note: '' };
}

describe('Fix 154: dates', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-12-27', 10)).toBe('2027-01-06');
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(latestExpenseDate(TODAY)).toBe('2027-02-25');
  });

  it('an expense may be dated up to 60 days ahead, not 61', () => {
    expect(expenseDateProblem(TODAY, TODAY)).toBeNull();
    expect(expenseDateProblem('2026-01-01', TODAY)).toBeNull();
    expect(expenseDateProblem('2027-02-25', TODAY)).toBeNull();
    expect(expenseDateProblem('2027-02-26', TODAY)).toBe('That date is too far ahead. The latest is 25 Feb 2027.');
    expect(expenseDateProblem('', TODAY)).toBe('Pick the date.');
  });

  it('dated ahead means after today', () => {
    expect(isAhead('2026-12-28', TODAY)).toBe(true);
    expect(isAhead(TODAY, TODAY)).toBe(false);
    expect(isAhead(null, TODAY)).toBe(false);
  });

  it('before migration-094 the database refusal of a future date reads "Needs the latest database update."', () => {
    expect(advanceSaveError("The date can't be in the future.", '2027-01-05', TODAY)).toBe(NEEDS_DB_UPDATE);
    expect(advanceSaveError("The date can't be in the future.", TODAY, TODAY)).toBe("The date can't be in the future.");
    expect(advanceSaveError('Pick a category.', '2027-01-05', TODAY)).toBe('Pick a category.');
  });
});

describe('Fix 154: the Expenses month list', () => {
  it('lists the months within 60 days ahead first (newest first), then this month and back', () => {
    const months = expenseMonths(TODAY, 24);
    expect(months.slice(0, 4)).toEqual(['2027-02', '2027-01', '2026-12', '2026-11']);
    expect(months).toHaveLength(26);
    expect(months[months.length - 1]).toBe('2025-01');
  });

  it('early in a month, 60 days ahead reaches two months ahead only when it gets there', () => {
    expect(expenseMonths('2026-03-01', 2)).toEqual(['2026-04', '2026-03', '2026-02']);
    expect(expenseMonths('2026-03-03', 1)).toEqual(['2026-05', '2026-04', '2026-03']);
  });
});

describe('Fix 154: the Kaarbar preview (classifyExpenses)', () => {
  it('an expense dated today+1 .. today+60 is new and dated ahead', () => {
    const preview = classifyExpenses([row(1, '2026-12-28'), row(2, '2027-02-25'), row(3, TODAY)], CTX);
    expect(preview.map((r) => [r.status, r.ahead])).toEqual([
      ['new', true],
      ['new', true],
      ['new', false],
    ]);
    expect(expenseImportRows(preview, new Map()).map((r) => r.date)).toEqual(['2026-12-28', '2027-02-25', TODAY]);
  });

  it('more than 60 days ahead is "date is too far ahead"', () => {
    const [r] = classifyExpenses([row(1, '2027-02-26')], CTX);
    expect([r.status, r.reason]).toEqual(['bad', 'date is too far ahead']);
  });

  it('a future profit share stays out as "date is in the future"; one dated today is profit share', () => {
    const preview = classifyExpenses([row(1, '2027-01-05', 'PROFIT SHARE'), row(2, TODAY, 'PROFIT SHARE')], CTX);
    expect(preview.map((r) => [r.status, r.reason])).toEqual([
      ['bad', 'date is in the future'],
      ['profitShare', 'profit share'],
    ]);
  });

  it('before migration-094 a future expense is "Needs the latest database update." and the rest still import', () => {
    const preview = classifyExpenses([row(1, '2027-01-05'), row(2, TODAY)], { ...CTX, advanceDays: 0 });
    expect(preview.map((r) => [r.status, r.reason])).toEqual([
      ['bad', NEEDS_DB_UPDATE],
      ['new', 'new'],
    ]);
    expect(expenseImportRows(preview, new Map()).map((r) => r.bill_no)).toEqual(['102']);
  });

  it('a future expense in a locked month or already imported keeps that reason', () => {
    const preview = classifyExpenses([row(1, '2027-01-05'), row(2, '2027-01-06')], {
      ...CTX,
      lockedMonths: new Set(['2027-01']),
      billNos: new Set(['102']),
    });
    expect(preview.map((r) => r.status)).toEqual(['locked', 'already']);
  });
});
