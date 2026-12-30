import { fetchAdminOrderDetail } from './adminData';
import { fetchOrderPayments, type OrderPayment } from './payments';
import { readCopy, writeCopy } from './screenCopy';
import type { OrderWithDetails } from '../types';

export interface OrderCopy {
  order: OrderWithDetails;
  payments: OrderPayment[] | null;
}

export const orderCopyKey = (userId: string | null | undefined, orderNumber: string): string | null =>
  userId ? `order:${userId}:${orderNumber}` : null;

/** How many of the newest orders are read ahead of a tap. */
const WARM_COUNT = 10;

/** Reads the newest orders ahead of time, one after another so the list
 *  itself is never slowed. An order already kept is not read again. */
export async function warmOrderCopies(
  userId: string,
  orders: { id: string; order_number: string }[],
  stop: () => boolean
): Promise<void> {
  for (const row of orders.slice(0, WARM_COUNT)) {
    if (stop() || document.visibilityState !== 'visible') return;
    const key = orderCopyKey(userId, row.order_number);
    if (!key || readCopy(key)) continue;
    const [order, payments] = await Promise.all([fetchAdminOrderDetail(row.id), fetchOrderPayments(row.id)]);
    if (stop() || !order) return;
    writeCopy<OrderCopy>(key, { order, payments });
  }
}
