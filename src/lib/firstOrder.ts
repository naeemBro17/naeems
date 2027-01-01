import { formatTaka } from './format';
import { supabase } from './supabase';

/**
 * Fix 175: money off the first order. An ordinary promo code in the
 * database (FIRST-ORDER) that checkout adds by itself. The browser only
 * shows it: who may have it, and the last check when the order is saved,
 * are the database's (migration-106).
 */
export const FIRST_ORDER_CODE = 'FIRST-ORDER';

/** Fix 176: the smallest order the coupon works on, as saved in Admin →
 *  Promo codes. Missing or broken = 1500, like first_order_rule(). */
export const FIRST_ORDER_MIN = 1500;
export function firstOrderMin(saved: string | null | undefined): number {
  const text = (saved ?? '').trim();
  return /^\d{1,7}$/.test(text) && Number(text) > 0 ? Number(text) : FIRST_ORDER_MIN;
}

export interface FirstOrderOffer {
  amount: number;
  /** The smallest order it works on. */
  min: number;
  days: number;
}

export interface FirstOrderCoupon {
  amount: number;
  min: number;
}

function positive(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseFirstOrderOffer(raw: unknown): FirstOrderOffer | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const amount = positive(o.amount);
  const min = positive(o.min);
  const days = positive(o.days);
  return amount !== null && min !== null && days !== null ? { amount, min, days } : null;
}

let asked: Promise<FirstOrderOffer | null> | null = null;

/** What an invitation may promise right now. null: switched off, a campaign
 *  is running, or the database update has not run yet. */
export function fetchFirstOrderOffer(): Promise<FirstOrderOffer | null> {
  asked ??= Promise.resolve(supabase.rpc('first_order_offer')).then(
    ({ data, error }) => (error ? null : parseFirstOrderOffer(data)),
    () => null
  );
  return asked;
}

/** This signed-in customer's own coupon for an order to this number. */
export async function fetchMyFirstOrderCoupon(phone: string | null): Promise<FirstOrderCoupon | null> {
  const { data, error } = await supabase.rpc('my_first_order_coupon', { p_phone: phone });
  if (error || typeof data !== 'object' || data === null) return null;
  const o = data as Record<string, unknown>;
  const amount = positive(o.amount);
  const min = positive(o.min);
  return amount !== null && min !== null ? { amount, min } : null;
}

/** Whether the coupon comes off this cart. */
export function firstOrderApplies(coupon: FirstOrderCoupon | null, subtotal: number, promoBase: number): boolean {
  return coupon !== null && subtotal >= coupon.min && promoBase > 0;
}

export function isFirstOrderCode(code: string | null | undefined): boolean {
  return (code ?? '').trim().toUpperCase() === FIRST_ORDER_CODE;
}

/** "৳50", with no space a line could break at. */
export function takaTight(amount: number): string {
  return formatTaka(amount).replace(/\s/g, '');
}
