import { supabase } from './supabase';
import { fetchCustomerOrders, type CustomerOrderRow, type CustomerRow } from './adminData';
import { NO_ROLES, type ContactRoles, type NumberRole } from './customerProfile';
import type { OrderSource } from '../types';

/**
 * Fix 74.1: the database calls of the new Customers screens
 * (migration-071, staff only). Before migration-071 is run every read
 * answers "nothing" (no photos, no wallets, the main number for every
 * role) and the screens look as they did, minus those extras.
 */

const FUNCTION_NOT_FOUND = 'PGRST202';
export const NEEDS_FIX741_UPDATE = 'This needs the Fix 74.1 database update (migration-071).';

export interface CustomerLogin {
  photoUrl: string | null;
  /** 'google', 'email' … as the sign-in service names it. */
  provider: string | null;
  lastSignInAt: string | null;
}

/** Photo, login kind and last sign-in of every login customer, by key. */
export async function fetchCustomerLogins(): Promise<Map<string, CustomerLogin>> {
  const map = new Map<string, CustomerLogin>();
  const { data, error } = await supabase.rpc('admin_customer_logins');
  if (error) return map;
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    map.set(r.customer_key as string, {
      photoUrl: (r.photo_url as string | null) || null,
      provider: (r.provider as string | null) || null,
      lastSignInAt: (r.last_sign_in_at as string | null) ?? null,
    });
  }
  return map;
}

/** What each customer has in their wallet, by key (only keys above 0). */
export async function fetchCustomerWallets(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const { data, error } = await supabase.rpc('admin_customer_wallets');
  if (error) return map;
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const balance = Number(r.balance);
    if (Number.isFinite(balance) && balance !== 0) map.set(r.customer_key as string, balance);
  }
  return map;
}

/** The numbers picked for delivery and WhatsApp (null = the main number). */
export async function fetchContactRoles(customerKey: string): Promise<{ roles: ContactRoles; live: boolean }> {
  const { data, error } = await supabase.rpc('admin_customer_contact_roles', { p_customer_key: customerKey });
  if (error) return { roles: NO_ROLES, live: false };
  const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return {
    roles: {
      delivery: (raw.delivery_phone as string | null) || null,
      whatsapp: (raw.whatsapp_phone as string | null) || null,
    },
    live: true,
  };
}

export async function setNumberRole(customerKey: string, phone: string, role: NumberRole): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('admin_set_number_role', { p_customer_key: customerKey, p_phone: phone, p_role: role });
  if (!error) return { error: null };
  return { error: error.code === FUNCTION_NOT_FOUND ? NEEDS_FIX741_UPDATE : error.message?.trim() || 'Could not save' };
}

export async function setCustomerName(customerKey: string, name: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('admin_set_customer_name', { p_customer_key: customerKey, p_name: name.trim() });
  if (!error) return { error: null };
  return { error: error.code === FUNCTION_NOT_FOUND ? NEEDS_FIX741_UPDATE : error.message?.trim() || 'Could not save the name' };
}

/** The number picked for WhatsApp for the customer of an order (null =
 *  the order's own phone, or before migration-071). */
export async function fetchOrderWhatsAppPhone(orderId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('admin_order_whatsapp_phone', { p_order_id: orderId });
  if (error) return null;
  return typeof data === 'string' && data.trim() !== '' ? data : null;
}

export interface CustomerPageOrder extends CustomerOrderRow {
  /** The order's private note (staff only); null before migration-071. */
  note: string | null;
  source: OrderSource | null;
}

/** One customer's orders with their private note and source
 *  (admin_customer_orders_v3); before migration-071 the v2 list. */
export async function fetchCustomerPageOrders(customer: Pick<CustomerRow, 'key' | 'id'>): Promise<CustomerPageOrder[]> {
  const v3 = await supabase.rpc('admin_customer_orders_v3', { p_customer_key: customer.key });
  if (!v3.error) {
    return ((v3.data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: r.id as string,
      order_number: r.order_number as string,
      created_at: r.created_at as string,
      status: r.status as string,
      item_count: Number(r.item_count ?? 0),
      total: r.total === null || r.total === undefined ? null : Number(r.total),
      due: r.due === null || r.due === undefined ? null : Number(r.due),
      note: (r.note as string | null) || null,
      source: (r.source as OrderSource | null) ?? null,
    }));
  }
  const old = await fetchCustomerOrders(customer);
  return old.map((o) => ({ ...o, note: null, source: null }));
}

/** The product names in some orders, one text per order (for the
 *  customer page's search; read only when the search is first used). */
export async function fetchOrderProductNames(orderIds: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (orderIds.length === 0) return map;
  const { data, error } = await supabase.from('order_items').select('order_id, product_name, variant_label').in('order_id', [...orderIds]);
  if (error) return map;
  for (const r of (data ?? []) as { order_id: string; product_name: string | null; variant_label: string | null }[]) {
    const text = [r.product_name, r.variant_label].filter(Boolean).join(' ');
    map.set(r.order_id, `${map.get(r.order_id) ?? ''} ${text}`.trim());
  }
  return map;
}

export interface StatementLine {
  order_id: string;
  product_name: string;
  variant_label: string | null;
  quantity: number;
  line_total: number;
}

/** The lines of some orders for the Statement PDF. */
export async function fetchStatementLines(orderIds: readonly string[]): Promise<StatementLine[]> {
  if (orderIds.length === 0) return [];
  const { data, error } = await supabase
    .from('order_items')
    .select('order_id, product_name, variant_label, quantity, line_total')
    .in('order_id', [...orderIds]);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    order_id: r.order_id as string,
    product_name: (r.product_name as string) ?? '',
    variant_label: (r.variant_label as string | null) ?? null,
    quantity: Number(r.quantity ?? 0),
    line_total: Number(r.line_total ?? 0),
  }));
}
