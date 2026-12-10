// Batch 81: campaign bundles in the cart. A bundle is ONE locked cart card
// (its products cannot be changed one by one), kept in its own list beside
// the loose product lines, under its own storage key so an old saved cart
// keeps working untouched. The database works every price out itself
// (bundle_expand_items); the cart only sends {bundle_id, quantity}.
import { optionVariantId } from './cartStock';
import type { CampaignBundle } from './campaignBundles';

export interface CartBundleLine {
  productId: string;
  variantId: string | null;
  name: string;
  label: string | null;
}

export interface CartBundle {
  bundleId: string;
  campaignId: string;
  name: string;
  quantity: number;
  /** Bundle price per bundle when it was added (display only; the database works the real price out). */
  priceAtAdd: number;
  /** What the same products cost separately at the campaign prices, when added. */
  separateAtAdd: number;
  lines: CartBundleLine[];
}

/** Why a bundle in the cart cannot be bought right now. */
export type CartBundleProblem = 'sold-out' | 'gone';

export const BUNDLES_KEY = 'nph_cart_bundles';

export const BUNDLE_ADDED_TEXT = 'Bundle added to cart';
export const BUNDLE_SOLD_OUT_TEXT = 'Sold out. Remove this bundle to continue.';
export const BUNDLE_GONE_TEXT = 'This bundle is no longer available. Remove it to continue.';
export const BUNDLE_COUPON_NOTE = "Coupons can't be used on bundles.";

export function bundleProblemText(problem: CartBundleProblem): string {
  return problem === 'sold-out' ? BUNDLE_SOLD_OUT_TEXT : BUNDLE_GONE_TEXT;
}

function isLine(value: unknown): value is CartBundleLine {
  if (typeof value !== 'object' || value === null) return false;
  const l = value as Record<string, unknown>;
  return (
    typeof l.productId === 'string' &&
    (l.variantId === null || typeof l.variantId === 'string') &&
    typeof l.name === 'string' &&
    (l.label === null || typeof l.label === 'string')
  );
}

/** One saved bundle back from storage, or null when it is not one. */
export function normalizeCartBundle(raw: unknown): CartBundle | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const b = raw as Record<string, unknown>;
  if (typeof b.bundleId !== 'string' || typeof b.campaignId !== 'string' || typeof b.name !== 'string') return null;
  if (typeof b.quantity !== 'number' || !Number.isFinite(b.quantity) || b.quantity < 1) return null;
  if (typeof b.priceAtAdd !== 'number' || typeof b.separateAtAdd !== 'number') return null;
  if (!Array.isArray(b.lines) || b.lines.length < 2 || !b.lines.every(isLine)) return null;
  return {
    bundleId: b.bundleId,
    campaignId: b.campaignId,
    name: b.name,
    quantity: Math.floor(b.quantity),
    priceAtAdd: b.priceAtAdd,
    separateAtAdd: b.separateAtAdd,
    lines: b.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, name: l.name, label: l.label })),
  };
}

export function loadCartBundles(): CartBundle[] {
  try {
    const raw = localStorage.getItem(BUNDLES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeCartBundle).filter((b): b is CartBundle => b !== null);
  } catch {
    return [];
  }
}

/** The same bundle again adds its quantity to the one already there. */
export function withBundleAdded(list: readonly CartBundle[], bundle: CartBundle): CartBundle[] {
  const units = Math.max(1, Math.floor(bundle.quantity));
  if (list.some((b) => b.bundleId === bundle.bundleId)) {
    return list.map((b) => (b.bundleId === bundle.bundleId ? { ...b, quantity: b.quantity + units } : b));
  }
  return [...list, { ...bundle, quantity: units }];
}

/** 0 or less removes it. */
export function withBundleQuantity(list: readonly CartBundle[], bundleId: string, quantity: number): CartBundle[] {
  if (quantity <= 0) return list.filter((b) => b.bundleId !== bundleId);
  const q = Math.floor(quantity);
  return list.map((b) => (b.bundleId === bundleId ? { ...b, quantity: q } : b));
}

/** Undo: the removed bundle back at its old place, as it was. */
export function withBundleRestored(list: readonly CartBundle[], bundle: CartBundle, index: number): CartBundle[] {
  const rest = list.filter((b) => b.bundleId !== bundle.bundleId);
  const at = Math.min(Math.max(index, 0), rest.length);
  return [...rest.slice(0, at), bundle, ...rest.slice(at)];
}

/** Products in the cart's bundles, counted per product (a bundle of 3 is 3 per unit). */
export function bundlePieces(list: readonly CartBundle[]): number {
  return list.reduce((sum, b) => sum + b.quantity * b.lines.length, 0);
}

export function bundlesSubtotal(list: readonly CartBundle[]): number {
  return list.reduce((sum, b) => sum + b.priceAtAdd * b.quantity, 0);
}

/** What the customer saves on a bundle line ("You save ৳298"), whole taka. */
export function bundleLineSaving(bundle: CartBundle): number {
  return Math.max(0, Math.round((bundle.separateAtAdd - bundle.priceAtAdd) * bundle.quantity));
}

/** Same product and size, the way place_order() compares them (the
 *  product's own size, picked as an option with the product's id, is the
 *  product itself). */
export function sameProduct(a: { productId: string; variantId: string | null }, b: { productId: string; variantId: string | null }): boolean {
  return a.productId === b.productId && optionVariantId(a.productId, a.variantId) === optionVariantId(b.productId, b.variantId);
}

/** Units of one product that the cart's bundles hold (optionally leaving one bundle out). */
export function bundleUnitsOf(
  list: readonly CartBundle[],
  product: { productId: string; variantId: string | null },
  exceptBundleId: string | null = null
): number {
  let units = 0;
  for (const b of list) {
    if (b.bundleId === exceptBundleId) continue;
    for (const l of b.lines) if (sameProduct(l, product)) units += b.quantity;
  }
  return units;
}

export interface LooseLine {
  productId: string;
  variantId: string | null;
  quantity: number;
}

export interface BundleRoom {
  /** The most of this bundle the cart may hold (0 = none). */
  max: number;
  /** The line that sets the most (for the limit message), or -1 when none does. */
  binding: number;
}

/**
 * The most of one bundle the cart may hold: for each product in it, what
 * that product allows (`capOf`: the order limit and stock for this buyer)
 * minus the units loose lines and other bundles already take of it. The
 * order limit counts bundle and loose units together, as place_order() does.
 */
export function bundleRoom(
  bundle: Pick<CartBundle, 'bundleId' | 'lines'>,
  loose: readonly LooseLine[],
  bundles: readonly CartBundle[],
  capOf: (productId: string, variantId: string | null) => number
): BundleRoom {
  let max = Number.POSITIVE_INFINITY;
  let binding = -1;
  bundle.lines.forEach((line, i) => {
    const sameInBundle = bundle.lines.filter((l) => sameProduct(l, line)).length;
    const looseUnits = loose.filter((l) => sameProduct(l, line)).reduce((sum, l) => sum + l.quantity, 0);
    const others = looseUnits + bundleUnitsOf(bundles, line, bundle.bundleId);
    const room = Math.floor((capOf(line.productId, line.variantId) - others) / sameInBundle);
    if (room < max) {
      max = room;
      binding = i;
    }
  });
  return { max: Math.max(0, max), binding };
}

/** The bundle part of the order the database gets. No price is ever sent. */
export function bundlePayload(list: readonly CartBundle[]): { bundle_id: string; quantity: number }[] {
  return list.map((b) => ({ bundle_id: b.bundleId, quantity: b.quantity }));
}

/** The bundles the live stock no longer fully covers, each with how many
 *  whole bundles it still does (0 = sold out). Loose lines keep their stock
 *  first (they were already corrected), then bundles in cart order.
 *  `availableOf` is null when stock sets no cap. */
export function bundlesCoveredByStock(
  bundles: readonly CartBundle[],
  loose: readonly LooseLine[],
  availableOf: (productId: string, variantId: string | null) => number | null
): { bundleId: string; name: string; available: number }[] {
  const used = new Map<string, number>();
  const key = (l: { productId: string; variantId: string | null }) => `${l.productId}:${optionVariantId(l.productId, l.variantId) ?? ''}`;
  for (const l of loose) used.set(key(l), (used.get(key(l)) ?? 0) + l.quantity);
  const changes: { bundleId: string; name: string; available: number }[] = [];
  for (const b of bundles) {
    let fits = b.quantity;
    for (const line of b.lines) {
      const available = availableOf(line.productId, line.variantId);
      if (available === null) continue;
      const perBundle = b.lines.filter((l) => sameProduct(l, line)).length;
      const left = Math.max(0, Math.floor(available) - (used.get(key(line)) ?? 0));
      fits = Math.min(fits, Math.floor(left / perBundle));
    }
    for (const line of b.lines) used.set(key(line), (used.get(key(line)) ?? 0) + fits);
    if (fits < b.quantity) changes.push({ bundleId: b.bundleId, name: b.name, available: fits });
  }
  return changes;
}

/** A cart bundle compared with what the database says is live now: 'gone'
 *  when it is not there, not shown to customers, its price changed or its
 *  products changed; null when it is the same. */
export function liveBundleProblem(bundle: CartBundle, live: readonly CampaignBundle[]): 'gone' | null {
  const found = live.find((b) => b.id === bundle.bundleId);
  if (!found || !found.is_live || found.campaign_id !== bundle.campaignId) return 'gone';
  if (Math.abs(found.bundle_price - bundle.priceAtAdd) > 0.004) return 'gone';
  if (found.items.length !== bundle.lines.length) return 'gone';
  const same = found.items.every((item, i) => {
    const line = bundle.lines[i];
    return item.quantity === 1 && sameProduct({ productId: item.product_id, variantId: item.variant_id }, line);
  });
  return same ? null : 'gone';
}

/* ------------------------------------------------------------- saved orders */

/** An order line as far as bundle grouping is concerned. */
export interface BundledOrderLine {
  bundle_id?: string | null;
  bundle_name?: string | null;
  quantity: number;
  line_total: number;
}

export type OrderLineGroup<T extends BundledOrderLine> =
  | { kind: 'line'; line: T }
  | { kind: 'bundle'; key: string; name: string; quantity: number; total: number; lines: T[] };

/**
 * A saved order's lines with each bundle's lines put together as one row
 * (in the place its first line had). Lines that share a bundle_id are one
 * bundle; a line whose bundle was deleted since (bundle_id emptied, name
 * kept) groups by its name. Old orders have neither and stay as they were.
 * The group's quantity is how many bundles (every line of a bundle has the
 * same quantity), its total the sum of its lines.
 */
export function groupOrderLines<T extends BundledOrderLine>(lines: readonly T[]): OrderLineGroup<T>[] {
  const out: OrderLineGroup<T>[] = [];
  const groups = new Map<string, Extract<OrderLineGroup<T>, { kind: 'bundle' }>>();
  for (const line of lines) {
    const name = line.bundle_name?.trim() ?? '';
    if (!line.bundle_id && name === '') {
      out.push({ kind: 'line', line });
      continue;
    }
    const key = line.bundle_id ? `id:${line.bundle_id}` : `name:${name}`;
    const group = groups.get(key);
    if (group) {
      group.lines.push(line);
      group.total += Number(line.line_total);
      group.quantity = Math.min(group.quantity, line.quantity);
    } else {
      const created: Extract<OrderLineGroup<T>, { kind: 'bundle' }> = {
        kind: 'bundle',
        key,
        name: name === '' ? 'Bundle' : name,
        quantity: line.quantity,
        total: Number(line.line_total),
        lines: [line],
      };
      groups.set(key, created);
      out.push(created);
    }
  }
  return out;
}

