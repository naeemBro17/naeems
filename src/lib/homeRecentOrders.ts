import { supabase } from './supabase';
import type { OrderStatus } from '../types';

/** Batch 75 Part 1: one row of Home's "Recent orders". */
export interface RecentOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  total: number;
  status: OrderStatus;
  createdAt: string;
  /** Units on the order (null when they could not be read). */
  items: number | null;
}

/**
 * The newest website orders (old Kaarbar ones left out, the same as the
 * Orders page). One small read: five orders and their item quantities.
 * Null when they could not be read.
 */
export async function fetchRecentOrders(limit = 5): Promise<RecentOrder[] | null> {
  const { data, error } = await supabase
    .from('orders')
    .select('id, order_number, customer_name, total, status, created_at, order_items(quantity)')
    .neq('source', 'kaarbar')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('fetchRecentOrders failed:', error.message);
    return null;
  }
  return ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const lines = row.order_items as { quantity: number | null }[] | null | undefined;
    return {
      id: String(row.id),
      orderNumber: String(row.order_number ?? ''),
      customerName: String(row.customer_name ?? ''),
      total: Number(row.total ?? 0),
      status: row.status as OrderStatus,
      createdAt: String(row.created_at),
      items: Array.isArray(lines) ? lines.reduce((sum, l) => sum + (l.quantity ?? 0), 0) : null,
    };
  });
}
