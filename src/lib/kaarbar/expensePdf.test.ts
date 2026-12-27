import { describe, expect, it } from 'vitest';
import { SAMPLE_EXPENSES, asPdfText, expenseReportPieces } from '../../test/fix153Layout';
import type { MoneyAccount } from '../money/types';
import { NOT_EXPENSE_REPORT, readExpensePdf, siteCategoryName, withoutExpenseWord } from './expensePdf';
import { classifyExpenses, isProfitShare } from './parse';

/* Fix 153: Kaarbar's Expense report as a PDF → the same rows the Excel
   reader gives. Made-up reports with the real layout (src/test/fix153Layout). */

const CASH: MoneyAccount = { id: 'cash-1', name: 'Cash', kind: 'cash', payment_method: null, archived: false, sort_order: 1 };

describe('readExpensePdf', () => {
  it('reads the 11 sample rows: bill numbers, dates, wrapped names, amounts; total ৳22,560', () => {
    const r = readExpensePdf(asPdfText(expenseReportPieces()));
    expect(r.error).toBeNull();
    expect(r.reportCount).toBe(11);
    expect(r.reportTotal).toBe(22560);
    expect(r.rows).toHaveLength(11);
    expect(r.rows.map((x) => x.billNo)).toEqual(['112', '111', '110', '109', '108', '107', '106', '105', '104', '103', '102']);
    expect(r.rows.reduce((s, x) => s + (x.amount ?? 0), 0)).toBe(22560);
    expect(r.rows[0]).toMatchObject({ date: '2027-01-01', type: 'Expense', category: 'Salaries Expense', amount: 4400, note: '', mode: '' });
    // A name wrapped onto 2 lines and onto 3 lines.
    expect(r.rows[1].category).toBe('Subscriptions (Ai / Services) Expense');
    expect(r.rows[4].category).toBe('Customers Gifts / Disbursement / Offer Expense');
    expect(r.rows[10]).toMatchObject({ date: '2026-12-04', amount: 1160 });
  });

  it('a report over several pages (title block and header repeated) still gives every row once', () => {
    const r = readExpensePdf(asPdfText(expenseReportPieces(SAMPLE_EXPENSES, { perPage: 4 })));
    expect(r.error).toBeNull();
    expect(r.rows.map((x) => x.billNo)).toEqual(SAMPLE_EXPENSES.map((x) => String(x.bill)));
    expect(r.rows[4].category).toBe('Customers Gifts / Disbursement / Offer Expense');
  });

  it('refuses a report whose rows do not add up to its total, or whose count differs: nothing is returned', () => {
    const wrongTotal = readExpensePdf(asPdfText(expenseReportPieces(SAMPLE_EXPENSES, { total: 'Tk. 22,570' })));
    expect(wrongTotal.rows).toEqual([]);
    expect(wrongTotal.error).toBe('The PDF could not be read completely: the expenses found add up to Tk. 22,560, the report says Tk. 22,570. Nothing was imported.');

    const missingRow = readExpensePdf(asPdfText(expenseReportPieces(SAMPLE_EXPENSES.slice(1), { count: 11 })));
    expect(missingRow.rows).toEqual([]);
    expect(missingRow.error).toBe('The PDF could not be read completely: found 10 expenses, the report says 11. Nothing was imported.');
  });

  it('refuses a report that is not Type: Expense', () => {
    const r = readExpensePdf(asPdfText(expenseReportPieces(SAMPLE_EXPENSES, { type: 'Sale' })));
    expect(r.rows).toEqual([]);
    expect(r.error).toBe(NOT_EXPENSE_REPORT);
  });

  it('refuses a PDF that is not the report at all', () => {
    const r = readExpensePdf(asPdfText([{ str: 'Hello', x: 10, y: 10, size: 9, page: 1 }]));
    expect(r.rows).toEqual([]);
    expect(r.error).toMatch(/does not look like Kaarbar/);
  });
});

describe('PDF rows through the existing preview', () => {
  const rows = readExpensePdf(asPdfText(expenseReportPieces())).rows.map((r) => ({ ...r, mode: 'Cash' }));
  const ctx = { startDate: '2026-11-13', today: '2026-12-27', lockedMonths: new Set<string>(), billNos: new Set<string>(), accounts: [CASH] };

  it('before migration-094: the two 1 January rows stay out as "Needs the latest database update.", the rest are new', () => {
    const preview = classifyExpenses(rows, ctx);
    expect(preview.filter((r) => r.status === 'new')).toHaveLength(9);
    expect(preview.filter((r) => r.status === 'bad').map((r) => [r.billNo, r.reason])).toEqual([
      ['112', 'Needs the latest database update.'],
      ['111', 'Needs the latest database update.'],
    ]);
    expect(preview.every((r) => r.account?.id === 'cash-1')).toBe(true);
  });

  it('Fix 154: with migration-094 the two 1 January rows are new expenses, dated ahead', () => {
    const preview = classifyExpenses(rows, { ...ctx, advanceDays: 60 });
    expect(preview.filter((r) => r.status === 'new')).toHaveLength(11);
    expect(preview.filter((r) => r.ahead).map((r) => r.billNo)).toEqual(['112', '111']);
  });

  it('a bill already on the site shows "already on the site"', () => {
    const preview = classifyExpenses(rows, { ...ctx, billNos: new Set(['110', '109']) });
    expect(preview.filter((r) => r.status === 'already').map((r) => r.billNo)).toEqual(['110', '109']);
  });
});

describe('category names and profit share', () => {
  const site = ['Salaries', 'Subscriptions (Ai / Services)', 'Bank Fees', 'Materials', 'Customers Gifts / Disbursement / Offer'];

  it('matches the full name first, then without the trailing "Expense", else keeps the name (a new category)', () => {
    expect(siteCategoryName('Salaries Expense', site)).toBe('Salaries');
    expect(siteCategoryName('customers gifts / disbursement / offer  Expense', site)).toBe('Customers Gifts / Disbursement / Offer');
    expect(siteCategoryName('Salaries Expense', [...site, 'Salaries Expense'])).toBe('Salaries Expense');
    expect(siteCategoryName('Rent Expense', site)).toBe('Rent Expense');
    expect(withoutExpenseWord('Bank Fees Expense')).toBe('Bank Fees');
  });

  it('"Profit Share Expense" is profit share; "Salaries Expense" is not', () => {
    expect(isProfitShare('Profit Share Expense')).toBe(true);
    expect(isProfitShare('PROFIT SHARE')).toBe(true);
    expect(isProfitShare('Salaries Expense')).toBe(false);
    expect(isProfitShare('Expense')).toBe(false);
  });
});
