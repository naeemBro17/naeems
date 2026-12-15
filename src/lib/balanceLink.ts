import { supabase } from './supabase';

/**
 * Fix 94: the customer's balance page (/balance/<secret>), opened from the
 * due reminder. The database (customer_balance, migration-088) answers
 * only for the customer the secret belongs to: their unpaid website orders
 * and ONE "earlier balance" number (old Kaarbar orders and the opening
 * balance, never itemised).
 */
export interface BalanceOrder {
  orderNumber: string;
  createdAt: string;
  total: number;
  paid: number;
  due: number;
}

export interface CustomerBalance {
  total: number;
  earlier: number;
  orders: BalanceOrder[];
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** The answer read into numbers, newest order first. Null for anything that
 *  is not a balance (a wrong link answers null). */
export function readBalance(raw: unknown): CustomerBalance | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const orders = (Array.isArray(r.orders) ? r.orders : [])
    .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
    .map((o) => ({
      orderNumber: String(o.order_number ?? ''),
      createdAt: String(o.created_at ?? ''),
      total: num(o.total),
      paid: num(o.paid),
      due: num(o.due),
    }))
    .filter((o) => o.due > 0)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { total: num(r.total), earlier: num(r.earlier), orders };
}

/** Nothing left to pay (a credit counts as nothing due). */
export function isAllPaid(balance: CustomerBalance): boolean {
  return balance.total <= 0 && balance.orders.length === 0;
}

export type BalanceAnswer = { state: 'ok'; balance: CustomerBalance } | { state: 'invalid' } | { state: 'error' };

export async function fetchCustomerBalance(token: string): Promise<BalanceAnswer> {
  const { data, error } = await supabase.rpc('customer_balance', { p_token: token });
  if (error) return { state: 'error' };
  const balance = readBalance(data);
  return balance ? { state: 'ok', balance } : { state: 'invalid' };
}
