import { dayText } from './format';

/**
 * Fix 154: an expense (only an expense) may be dated up to 60 days ahead —
 * "paid in advance". Its money leaves the account at once, it counts in
 * profit on its own date, and the Balance check shows it as Paid in advance
 * until then. The database (migration-094) checks the same limit.
 */
export const ADVANCE_DAYS = 60;

/** Shown when a future date reaches a database without migration-094. */
export const NEEDS_DB_UPDATE = 'Needs the latest database update.';

/** The message the database gives for a future date before migration-094. */
const OLD_FUTURE_ERROR = "The date can't be in the future.";

/** "2026-12-27" plus n days, as "YYYY-MM-DD". */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The latest date an expense may have. */
export function latestExpenseDate(today: string): string {
  return addDays(today, ADVANCE_DAYS);
}

/** Dated after today. */
export function isAhead(date: string | null, today: string): boolean {
  return date !== null && date > today;
}

/** What is wrong with an expense's date, or null (the same rule as the database). */
export function expenseDateProblem(date: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Pick the date.';
  const latest = latestExpenseDate(today);
  if (date > latest) return `That date is too far ahead. The latest is ${dayText(latest)}.`;
  return null;
}

/** A database refusal of a future date before migration-094, in plain words. */
export function advanceSaveError(error: string, date: string, today: string): string {
  return isAhead(date, today) && error.trim() === OLD_FUTURE_ERROR ? NEEDS_DB_UPDATE : error;
}

/**
 * The Expenses screen's months, newest first: the months that start within
 * the next 60 days (an expense may be dated there), then this month and the
 * months before it (`back` in all, this month included).
 */
export function expenseMonths(today: string, back: number): string[] {
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const month = (offset: number) => new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
  const latest = latestExpenseDate(today).slice(0, 7);
  const ahead: string[] = [];
  for (let i = 1; month(i) <= latest; i += 1) ahead.unshift(month(i));
  return [...ahead, ...Array.from({ length: back }, (_, i) => month(-i))];
}
