import type { Order } from '../types';
import { formatTakaBd } from './adminNav';
import { normalizeCollectMode } from './paymentPlan';

const DAY_MS = 86_400_000;

/** "2026-12-29": the day in Bangladesh. */
export function dhakaDayKey(at: string | Date): string {
  return new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
}

export interface OrderDay<T> {
  key: string;
  /** "Today", "Yesterday", "28 Dec" or "28 Dec 2025" (another year). */
  label: string;
  /** The date itself beside Today / Yesterday, else null. */
  date: string | null;
  orders: T[];
}

function dayText(key: string, thisYear: string): string {
  const other = key.slice(0, 4) !== thisYear;
  return new Date(`${key}T12:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(other ? { year: 'numeric' as const } : {}),
  });
}

/** The list cut into days, in the order it already has (never re-sorted). */
export function groupByDay<T extends { created_at: string }>(orders: readonly T[], now: Date = new Date()): OrderDay<T>[] {
  const today = dhakaDayKey(now);
  const yesterday = dhakaDayKey(new Date(now.getTime() - DAY_MS));
  const days: OrderDay<T>[] = [];
  for (const order of orders) {
    const key = dhakaDayKey(order.created_at);
    const last = days[days.length - 1];
    if (last && last.key === key) {
      last.orders.push(order);
      continue;
    }
    const text = dayText(key, today.slice(0, 4));
    const word = key === today ? 'Today' : key === yesterday ? 'Yesterday' : null;
    days.push({ key, label: word ?? text, date: word ? text : null, orders: [order] });
  }
  return days;
}

export interface OrderPayMark {
  text: string;
  /** Red: the customer owes this money. */
  red: boolean;
}

/** What the list and the order page say about money: red only for money the
 *  customer owes (delivered and not paid, or she pays later). */
export function orderPayMark(order: Pick<Order, 'status' | 'total' | 'collect_mode'>, due: number): OrderPayMark | null {
  if (order.status === 'cancelled' || order.status === 'returned') return null;
  if (due <= 0) return { text: 'Paid', red: false };
  const all = due >= order.total;
  if (order.status === 'delivered') return { text: all ? 'Unpaid' : `${formatTakaBd(due)} due`, red: true };
  if (normalizeCollectMode(order.collect_mode) === 'pay_later') return { text: 'Pays later', red: true };
  return { text: all ? 'COD' : `COD ${formatTakaBd(due)}`, red: false };
}
