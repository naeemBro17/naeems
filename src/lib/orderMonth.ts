import type { Order } from '../types';

/* Fix 72.4 — the admin Orders list's month bar. Months are counted in
   Bangladesh time (UTC+6), from the order's created date (the same date the
   list shows as "29 Nov"). */

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "2026-11" for a date, in Bangladesh time. */
export function dhakaMonthKey(date: string | Date): string {
  const t = new Date(date).getTime() + DHAKA_OFFSET_MS;
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Move a "YYYY-MM" key by whole months. */
export function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split('-').map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

/** "November 2026" */
export function monthLabel(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

export function isValidMonthKey(value: string | null): value is string {
  return value !== null && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export interface OrderMonthStats {
  /** Orders that are not cancelled (returned ones still count as orders). */
  orders: number;
  /** Sales the way Reports → Sales counts them: cancelled orders left
   *  out, a returned order counts as ৳0. */
  sales: number;
  /** What customers still owe on these orders (the Due chip's orders). */
  unpaid: number;
}

/**
 * The three numbers on the month bar, for orders already picked for the
 * month. Fix 91: Home's Sales card uses the same rule in the database
 * (sales_billed(), migration-084); change both together. `dueOf` is the Orders tab's own "still owed" map (the Due chip),
 * which already leaves out cancelled and returned orders.
 */
export function orderMonthStats(
  orders: readonly Pick<Order, 'id' | 'status' | 'total'>[],
  dueOf: ReadonlyMap<string, number>
): OrderMonthStats {
  let count = 0;
  let sales = 0;
  let unpaid = 0;
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    count += 1;
    if (o.status !== 'returned') sales += o.total;
    unpaid += dueOf.get(o.id) ?? 0;
  }
  return { orders: count, sales, unpaid };
}
