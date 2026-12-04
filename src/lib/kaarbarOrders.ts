import type { Order } from '../types';
import { fetchFirstKaarbarOrderAt, fetchKaarbarOrders } from './orders';
import { fetchAllPayments, type OrderPayment } from './payments';

/**
 * Batch 74: old Kaarbar bills are orders (source 'kaarbar'), all dated
 * before October 2026. The Orders list's main load leaves them out (about
 * 300 orders); they are read once per page visit, only when the list needs
 * them, and kept in memory.
 */

/** The last month that can hold an old Kaarbar order. */
export const KAARBAR_LAST_MONTH = '2026-09';

export interface KaarbarNeed {
  /** 'YYYY-MM' or 'all'. */
  month: string;
  searching: boolean;
  sourceFilter: string;
  /** The first old order's month; null = there are none (SQL not run). */
  firstMonth: string | null;
}

/** Whether the list must show old Kaarbar orders now: a month that can hold
 *  them, "All", a search, or the Kaarbar source filter. */
export function needsKaarbarOrders(n: KaarbarNeed): boolean {
  if (n.firstMonth === null) return false;
  if (n.month === 'all' || n.searching || n.sourceFilter === 'kaarbar') return true;
  return n.month >= n.firstMonth && n.month <= KAARBAR_LAST_MONTH;
}

/** The earliest month the month bar offers: the earlier of the loaded
 *  orders' first month and the first old Kaarbar order's month. */
export function earliestListMonth(loadedEarliest: string, firstKaarbarMonth: string | null): string {
  return firstKaarbarMonth !== null && firstKaarbarMonth < loadedEarliest ? firstKaarbarMonth : loadedEarliest;
}

/** Website and old orders in one list, newest first. */
export function mergeOrderLists(website: readonly Order[], kaarbar: readonly Order[] | null): Order[] {
  if (!kaarbar || kaarbar.length === 0) return [...website];
  return [...website, ...kaarbar].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/** Two payment maps (by order) in one. */
export function mergePaymentMaps(
  a: Map<string, OrderPayment[]> | null,
  b: Map<string, OrderPayment[]> | null
): Map<string, OrderPayment[]> | null {
  if (!a) return null;
  if (!b || b.size === 0) return a;
  const out = new Map(a);
  for (const [id, list] of b) out.set(id, [...(out.get(id) ?? []), ...list]);
  return out;
}

export interface KaarbarLoad {
  orders: Order[];
  payments: Map<string, OrderPayment[]>;
}

let firstAt: Promise<string | null> | null = null;
let load: Promise<KaarbarLoad | null> | null = null;

/** The first old order's created_at (read once per page visit). */
export function kaarbarFirstOrderAt(): Promise<string | null> {
  firstAt ??= fetchFirstKaarbarOrderAt();
  return firstAt;
}

/** The old orders and their history payments (read once per page visit). */
export function loadKaarbarOrders(): Promise<KaarbarLoad | null> {
  load ??= Promise.all([fetchKaarbarOrders(), fetchAllPayments('kaarbar')]).then(([orders, payments]) => {
    if (!orders || !payments) {
      load = null;
      return null;
    }
    return { orders, payments };
  });
  return load;
}

/** After a change on an old order (payment, edit): read them again next time. */
export function forgetKaarbarOrders(): void {
  load = null;
}

/** An old Kaarbar order's number ("SS0945"); website orders never look so. */
export function isKaarbarOrderNumber(orderNumber: string | null | undefined): boolean {
  return orderNumber !== null && orderNumber !== undefined && /^SS\d{4,}$/.test(orderNumber);
}

/** The order a due reminder links to: the customer's latest unpaid website
 *  order. A customer can't open an old Kaarbar order, so never that one
 *  (the database already picks a website order; this is the second guard).
 *  Null = the message goes without an order link. */
export function reminderOrderId(
  siteDue: number,
  latest: { latest_unpaid_order_id: string | null; latest_unpaid_order_number: string | null } | null
): string | null {
  if (siteDue <= 0 || !latest || !latest.latest_unpaid_order_id) return null;
  if (isKaarbarOrderNumber(latest.latest_unpaid_order_number)) return null;
  return latest.latest_unpaid_order_id;
}
