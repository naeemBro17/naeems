import { supabase } from './supabase';
import { PAYMENT_METHOD_NAMES, type PaymentMethodId } from './payments';
import type { SpreadLine } from './paymentSpread';

/* Fix 150: one customer payment ("Payment #N") spread over several orders
   (migration-092). The header holds no money; each part is an ordinary
   order payment with customer_payment_id set. Staff only. Until
   migration-092 is run every read here says "not ready" and the Receive
   payment sheet keeps its old one-order flow. */

/** The note on the part that went to the wallet (set by customer_receive_payment). */
const WALLET_PART = 'extra to the wallet';

export const SPREAD_NOT_READY = 'Payment spreading is not switched on yet. Ask your developer to run the latest database update.';

export interface CustomerPaymentPart {
  order_id: string;
  amount: number;
}

export interface CustomerPayment {
  id: string;
  number: number;
  amount: number;
  method: PaymentMethodId;
  paid_at: string;
  note: string | null;
  mode: 'oldest' | 'chosen';
  created_by_username: string | null;
  /** What it paid on each order (the wallet part not included), oldest order first. */
  parts: CustomerPaymentPart[];
  toWallet: number;
}

export interface PaidByPart {
  /** "Cash", "Paid in Kaarbar" … or null for a customer payment. */
  label: string | null;
  paymentId: string | null;
  number: number | null;
  amount: number;
}

export interface CustomerPaymentsData {
  /** false = migration-092 has not been run. */
  ready: boolean;
  payments: CustomerPayment[];
  /** Only for orders that a customer payment paid: who paid what on them. */
  paidBy: Map<string, PaidByPart[]>;
}

interface ErrorLike {
  code?: string;
  message?: string;
}

/** The function, table or column of migration-092 is not there yet. */
export function isSpreadMissing(error: ErrorLike | null | undefined): boolean {
  if (!error) return false;
  return ['42883', 'PGRST202', '42P01', 'PGRST205', '42703', 'PGRST204'].includes(error.code ?? '');
}

const round2 = (n: number) => Math.round(n * 100) / 100;

interface PaymentRow {
  id: string;
  order_id: string;
  kind: string;
  amount: number;
  method: PaymentMethodId;
  source: string;
  note: string | null;
  customer_payment_id: string | null;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function directLabel(row: PaymentRow): string {
  if (row.source === 'kaarbar_bill') return 'Paid in Kaarbar';
  if (row.source === 'previous_payment') return 'Previous balance';
  return PAYMENT_METHOD_NAMES[row.method] ?? 'Other';
}

/**
 * The customer payments that paid any of these orders (each payment's parts
 * oldest order first, the order the money was used in), and, for those
 * orders, who paid what. Read by
 * order, so a payment still shows after the customer was merged.
 */
export async function fetchCustomerPayments(orders: readonly { id: string; created_at: string }[]): Promise<CustomerPaymentsData> {
  const orderIds = orders.map((o) => o.id);
  const createdAt = new Map(orders.map((o) => [o.id, o.created_at]));
  const rows: PaymentRow[] = [];
  for (const part of chunks(orderIds, 80)) {
    const { data, error } = await supabase
      .from('order_payments')
      .select('id, order_id, kind, amount, method, source, note, customer_payment_id')
      .in('order_id', part);
    if (error) return { ready: !isSpreadMissing(error), payments: [], paidBy: new Map() };
    for (const r of (data ?? []) as Record<string, unknown>[]) {
      rows.push({
        id: r.id as string,
        order_id: r.order_id as string,
        kind: r.kind as string,
        amount: Number(r.amount),
        method: r.method as PaymentMethodId,
        source: r.source as string,
        note: (r.note as string | null) ?? null,
        customer_payment_id: (r.customer_payment_id as string | null) ?? null,
      });
    }
  }

  const ids = [...new Set(rows.map((r) => r.customer_payment_id).filter((id): id is string => id !== null))];
  if (ids.length === 0) {
    // Read the table once so a missing migration is noticed even with no payments yet.
    const probe = await supabase.from('customer_payments').select('id').limit(1);
    return { ready: !isSpreadMissing(probe.error), payments: [], paidBy: new Map() };
  }

  const headers: Record<string, unknown>[] = [];
  for (const part of chunks(ids, 80)) {
    const { data, error } = await supabase
      .from('customer_payments')
      .select('id, number, amount, method, paid_at, note, mode, created_by_username')
      .in('id', part);
    if (error) return { ready: !isSpreadMissing(error), payments: [], paidBy: new Map() };
    headers.push(...((data ?? []) as Record<string, unknown>[]));
  }

  const numberOf = new Map(headers.map((h) => [h.id as string, Number(h.number)]));
  const payments: CustomerPayment[] = headers.map((h) => {
    const mine = rows.filter((r) => r.customer_payment_id === h.id);
    const toWallet = round2(mine.filter((r) => r.note?.includes(WALLET_PART)).reduce((s, r) => s + r.amount, 0));
    const byOrder = new Map<string, number>();
    for (const r of mine) {
      if (r.note?.includes(WALLET_PART)) continue;
      byOrder.set(r.order_id, round2((byOrder.get(r.order_id) ?? 0) + r.amount));
    }
    return {
      id: h.id as string,
      number: Number(h.number),
      amount: Number(h.amount),
      method: h.method as PaymentMethodId,
      paid_at: h.paid_at as string,
      // The wallet part is shown on its own line; only Naeem's own note is kept.
      note: ((h.note as string | null) ?? '').replace(/(^| · )৳[d,.]+ went to the wallet$/, '').trim() || null,
      mode: h.mode === 'chosen' ? 'chosen' : 'oldest',
      created_by_username: (h.created_by_username as string | null) ?? null,
      parts: [...byOrder.entries()]
        .map(([order_id, amount]) => ({ order_id, amount }))
        .sort((a, b) => (createdAt.get(a.order_id) ?? '').localeCompare(createdAt.get(b.order_id) ?? '')),
      toWallet,
    };
  });

  const paidBy = new Map<string, PaidByPart[]>();
  const paidOrders = new Set(rows.filter((r) => r.customer_payment_id !== null).map((r) => r.order_id));
  for (const orderId of paidOrders) {
    const list: PaidByPart[] = [];
    for (const r of rows) {
      if (r.order_id !== orderId || r.kind !== 'payment' || r.method === 'store_wallet') continue;
      if (r.customer_payment_id) {
        if (r.note?.includes(WALLET_PART)) continue;
        const found = list.find((p) => p.paymentId === r.customer_payment_id);
        if (found) found.amount = round2(found.amount + r.amount);
        else list.push({ label: null, paymentId: r.customer_payment_id, number: numberOf.get(r.customer_payment_id) ?? null, amount: r.amount });
      } else {
        const label = directLabel(r);
        const found = list.find((p) => p.paymentId === null && p.label === label);
        if (found) found.amount = round2(found.amount + r.amount);
        else list.push({ label, paymentId: null, number: null, amount: r.amount });
      }
    }
    // Direct payments first, then the customer payments.
    list.sort((a, b) => Number(a.paymentId !== null) - Number(b.paymentId !== null));
    paidBy.set(orderId, list);
  }

  return { ready: true, payments, paidBy };
}

export interface ReceiveInput {
  customerKey: string;
  amount: number;
  method: PaymentMethodId;
  /** ISO time; null = now. */
  paidAt: string | null;
  note: string;
  /** null = oldest first. */
  allocations: readonly SpreadLine[] | null;
}

export type ReceiveAnswer = { ok: true; id: string; number: number | null } | { ok: false; missing: boolean; error: string };

export async function receiveCustomerPayment(input: ReceiveInput): Promise<ReceiveAnswer> {
  const { data, error } = await supabase.rpc('customer_receive_payment', {
    p_customer_key: input.customerKey,
    p_amount: input.amount,
    p_method: input.method,
    p_paid_at: input.paidAt,
    p_note: input.note.trim() || null,
    p_allocations: input.allocations ? input.allocations.map((l) => ({ order_id: l.id, amount: l.amount })) : null,
  });
  if (error) {
    const missing = isSpreadMissing(error);
    return { ok: false, missing, error: missing ? SPREAD_NOT_READY : (error.message ?? 'Could not save') };
  }
  const id = data as string;
  const header = await supabase.from('customer_payments').select('number').eq('id', id).maybeSingle();
  const number = header.data ? Number((header.data as { number: number }).number) : null;
  return { ok: true, id, number };
}

export async function deleteCustomerPayment(id: string): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc('customer_delete_payment', { p_id: id });
  if (!error) return { error: null };
  return { error: isSpreadMissing(error) ? SPREAD_NOT_READY : (error.message ?? 'Could not delete') };
}
