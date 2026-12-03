/**
 * Batch 73: the Monthly profit page (profit_month in migration-069). Every
 * sale counts in the month its order was created.
 */

export interface MonthProfitLine {
  key: string;
  label: string;
  hint: string | null;
  amount: number;
}

export interface MonthProfit {
  from: string;
  to: string;
  all_time: boolean;
  orders: number;
  cancelled_returned: number;
  sales: number;
  expenses: number;
  profit: number;
  due: number;
  due_orders: number;
  waiting_courier: number;
  estimated: boolean;
  missing_price_products: number;
  sales_lines: MonthProfitLine[];
  expense_lines: MonthProfitLine[];
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonth(value: string | null): value is string {
  return value !== null && MONTH.test(value);
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Share of the largest line, 0–100, for the thin bars. */
export function barWidth(amount: number, lines: readonly MonthProfitLine[]): number {
  const top = Math.max(0, ...lines.map((l) => Math.abs(l.amount)));
  if (top === 0) return 0;
  return Math.max(2, Math.round((Math.abs(amount) / top) * 100));
}
