// Fix 177: does this look like a bKash / Nagad transaction ID? Only the look:
// whether the money came is checked by Naeem in his own app, never here.
// Lengths counted on his real statements (1 Jan 2027): bKash 10 (EA15MRY5F7),
// Nagad 8 (76FTYVCE, 000GWFYW).
import { WALLET_NAMES, type WalletMethod } from './advanceDiscount';
import { supabase } from './supabase';

const LENGTH: Record<WalletMethod, number> = { bkash: 10, nagad: 8 };

export const TRX_EXAMPLE: Record<WalletMethod, string> = { bkash: '9AK2XYZ1AB', nagad: '7AB2XYZ1' };

/** As it is kept: capitals, without the spaces, "#" or "TrxID:" that come
 *  along when it is copied from a message. */
export function cleanTrxId(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/^\s*(TRX|TXN)\s*ID\s*[:#]?/, '')
    .replace(/[\s#:.-]/g, '');
}

export function looksLikeTrxId(method: WalletMethod, raw: string): boolean {
  const id = cleanTrxId(raw);
  if (id.length !== LENGTH[method] || !/^[A-Z0-9]+$/.test(id)) return false;
  // AAAAAAAAAA, 0000000000
  if (/^(.)\1+$/.test(id)) return false;
  // Every bKash ID has letters (the first two are letters).
  return method !== 'bkash' || /[A-Z]/.test(id);
}

/** What to tell the customer, or null when it looks right. */
export function trxIdProblem(method: WalletMethod, raw: string): string | null {
  if (raw.trim() === '') return 'Transaction ID is required';
  if (looksLikeTrxId(method, raw)) return null;
  const name = WALLET_NAMES[method];
  return `This doesn't look like a ${name} TrxID. Copy it from your ${name} message and paste it here.`;
}

/** For the admin's order page: where else this ID was used. Cancelled orders
 *  count too: money that came once was still sent once. A lookup that fails
 *  says nothing. */
export async function otherUsesOfTrxId(raw: string | null, orderId: string): Promise<string[]> {
  const id = cleanTrxId(raw ?? '');
  // Only plain letters and digits go into the search.
  if (!/^[A-Z0-9]{4,40}$/.test(id)) return [];
  const [orders, payments, wallet] = await Promise.all([
    supabase.from('orders').select('order_number').ilike('bkash_trx_id', id).neq('id', orderId).limit(5),
    supabase.from('order_payments').select('order_id, orders(order_number)').ilike('trx_id', id).neq('order_id', orderId).limit(5),
    supabase.from('store_wallet_requests').select('id').ilike('trx_id', id).limit(1),
  ]);
  const found = new Set<string>();
  for (const row of (orders.data ?? []) as { order_number: string }[]) found.add(`order ${row.order_number}`);
  for (const row of (payments.data ?? []) as unknown as { orders: { order_number: string } | null }[]) {
    if (row.orders) found.add(`order ${row.orders.order_number}`);
  }
  if ((wallet.data ?? []).length > 0) found.add('a My Wallet top-up');
  return [...found];
}
