// Fix 168: the database side of metaPurchases.ts (service role only).
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { MAX_ATTEMPTS, SENT_SOURCES, SENT_STATUSES, sendMetaPurchases, type MetaOrder, type MetaResult, type MetaStore } from './metaPurchases.ts';
import { isTestOrder } from './testOrders.ts';

interface EventRow {
  order_id: string;
  state: string;
  attempts: number;
}

function metaStore(client: SupabaseClient): MetaStore {
  return {
    async waiting(since) {
      const { data, error } = await client
        .from('orders')
        .select('id, order_number, source, status, customer_id, customer_name, customer_phone, total, created_at, order_items(product_id, quantity)')
        .in('source', [...SENT_SOURCES])
        .in('status', [...SENT_STATUSES])
        .gte('created_at', since)
        .order('created_at');
      if (error) throw new Error(error.message);
      const orders = (data ?? []) as unknown as MetaOrder[];
      if (orders.length === 0) return [];
      const { data: rows, error: rowsError } = await client
        .from('meta_purchase_events')
        .select('order_id, state, attempts')
        .in('order_id', orders.map((o) => o.id));
      // Without the table nothing is sent: it is what stops a second sending.
      if (rowsError) throw new Error(rowsError.message);
      const known = new Map(((rows ?? []) as EventRow[]).map((r) => [r.order_id, r]));
      return orders
        .map((order) => ({ order, row: known.get(order.id) }))
        .filter(({ row }) => !row || (row.state === 'failed' && row.attempts < MAX_ATTEMPTS))
        .map(({ order, row }) => ({ order, attempts: row?.attempts ?? 0 }));
    },
    isTest: (order) =>
      isTestOrder(
        { customerId: order.customer_id, customerName: order.customer_name, creatorId: null, creatorUsername: null },
        { testCustomerId: Deno.env.get('E2E_TEST_CUSTOMER_ID') ?? null, testStaffIds: [] }
      ),
    async record(orderId, state, attempts, detail) {
      const { error } = await client
        .from('meta_purchase_events')
        .upsert({ order_id: orderId, state, attempts, detail, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
    },
  };
}

/** Best effort: never throws, and does nothing until the token is set. */
export async function runMetaPurchases(client: SupabaseClient): Promise<MetaResult | { skipped: string }> {
  const token = Deno.env.get('META_CAPI_TOKEN');
  if (!token) return { skipped: 'META_CAPI_TOKEN is not set' };
  try {
    const { data } = await client.from('app_settings').select('value').eq('key', 'fb_pixel_id').maybeSingle();
    const pixelId = String((data as { value: unknown } | null)?.value ?? '').trim();
    if (!/^\d{10,20}$/.test(pixelId)) return { skipped: 'no Facebook Pixel ID in Settings' };
    const testCode = Deno.env.get('META_TEST_EVENT_CODE');
    const result = await sendMetaPurchases(metaStore(client), { pixelId, token, testCode }, new Date(), fetch);
    if (result.stopped) console.error('meta purchases stopped:', result.stopped);
    return result;
  } catch (err) {
    console.error('meta purchases failed:', err instanceof Error ? err.message : err);
    return { skipped: 'failed, see the log' };
  }
}
