import type { LiveCampaign } from './campaigns';

/**
 * Batch 78: a live campaign's free delivery. The ONE rule the cart, the
 * checkout, the admin's New order and place_order_core() (SQL
 * campaign_free_delivery_from()) all follow:
 *
 *   - Only campaigns that are live now count, and only when "Free delivery
 *     from" is set. With several, the lowest amount wins.
 *   - The products total after sale prices, BEFORE any promo code, advance
 *     discount or wallet, at or above the amount: delivery is ৳0, inside and
 *     outside Dhaka. The whole cart counts, not only the campaign's items.
 *   - The courier's real charge is still a cost (profit reads Steadfast's
 *     bill, never this); only what the customer pays for delivery changes.
 */

export interface FreeDeliveryRule {
  campaignId: string;
  campaignName: string;
  /** Free from this products total (taka). */
  from: number;
}

/** The rule in force among these live campaigns, or null. */
export function freeDeliveryRule(
  live: readonly Pick<LiveCampaign, 'id' | 'name' | 'free_delivery_from'>[]
): FreeDeliveryRule | null {
  let best: FreeDeliveryRule | null = null;
  for (const c of live) {
    const from = c.free_delivery_from;
    if (from === null || !Number.isFinite(from) || from <= 0) continue;
    if (best === null || from < best.from) best = { campaignId: c.id, campaignName: c.name, from };
  }
  return best;
}

/** Whole paisa, so 2499.999… never passes and 2500 never fails. */
function paisa(n: number): number {
  return Math.round(n * 100);
}

/** True when this products total gets free delivery under the rule. */
export function qualifiesForFreeDelivery(productsTotal: number, rule: FreeDeliveryRule | null): boolean {
  return rule !== null && paisa(productsTotal) >= paisa(rule.from);
}

/** The delivery charge the customer pays: 0 when the order qualifies,
 *  else the zone's normal fee. */
export function deliveryFeeAfterRule(zoneFee: number, productsTotal: number, rule: FreeDeliveryRule | null): number {
  return qualifiesForFreeDelivery(productsTotal, rule) ? 0 : zoneFee;
}

export interface FreeDeliveryProgress {
  unlocked: boolean;
  /** Taka still to add (0 once unlocked). */
  left: number;
  /** 0 to 1, how full the bar is. */
  ratio: number;
}

export function freeDeliveryProgress(productsTotal: number, rule: FreeDeliveryRule): FreeDeliveryProgress {
  const unlocked = qualifiesForFreeDelivery(productsTotal, rule);
  const left = unlocked ? 0 : (paisa(rule.from) - paisa(Math.max(0, productsTotal))) / 100;
  const ratio = unlocked ? 1 : Math.min(1, Math.max(0, productsTotal / rule.from));
  return { unlocked, left, ratio };
}

/** "৳2,500" (no space, the approved wording), "৳1,249.50" with paisa. */
export function takaTight(n: number): string {
  const whole = Math.round(n * 100) % 100 === 0;
  return `৳${n.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export function awayText(left: number): string {
  return `You are ${takaTight(left)} away from free delivery`;
}

export function overText(from: number): string {
  return `Free delivery on orders over ${takaTight(from)}`;
}
