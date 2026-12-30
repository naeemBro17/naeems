// Shared type definitions for the cart & checkout flow. Read by every screen
// (CartPage, DeliveryDetailsPage, OrderSummaryPage, OrderSuccessPage) and by
// useCheckoutState, which is the single source of truth these types describe.
// PromoCode itself is defined in the global types module (the admin Promo
// Codes panel manages the same rows outside the checkout flow) and is just
// re-exported here so this file stays the one-stop import for the feature.
import type { DiscountReason, OrderPaymentMethod, ProductListItem, PromoCode } from '../../types';
import type { CampaignStyle } from '../../lib/campaigns';
import type { CartBundle } from '../../lib/cartBundles';

export type { OrderPaymentMethod };

export type { PromoCode };

/** One cart line resolved against the product catalog for display. */
export interface CartItem {
  product: ProductListItem;
  quantity: number;
  /** Unit price captured when the item was added; immune to later price edits. */
  unitPrice: number;
  /** Batch 67: the retail (struck-through) price of one unit, or null when
   *  unknown. Shown struck through when it is above unitPrice. */
  retail: number | null;
  variantId: string | null;
  /** e.g. "AU · 340g" — snapshot label, shown in cart/summary/WhatsApp/PDF. */
  variantLabel: string | null;
  /** The selected variant's own photo, if it has one; null falls back to the
   *  product's own cover image (coverImage(product)) wherever a thumbnail is
   *  shown — the variant may have been deleted since, so this is resolved
   *  live from the current variant list, not stored with the cart line. */
  variantImage: string | null;
  /** The item's real price at order time, if different from unitPrice
   *  (Batch 22) — undefined for a real website cart line, where the two are
   *  always equal; set only when OrderDetailSheet's toOrderSnapshot()
   *  reshapes a manual order's line for the invoice PDF. */
  listPrice?: number;
  /** Why unitPrice is below listPrice (Batch 22) — invoice-only, same rule. */
  discountReason?: DiscountReason | null;
  /** Batch 66: the line is in a live campaign (unitPrice is its sale
   *  price; promo codes and the advance discount skip it). */
  sale?: CartLineSale | null;
}

/** Batch 66: the campaign a cart line is on sale in. */
export interface CartLineSale {
  campaignId: string;
  campaignName: string;
  style: CampaignStyle;
  endsAt: string;
  /** Struck through; savings are worked out from it. */
  retail: number;
}

// 'hand_delivered' (Batch 22) only ever appears on a manual order Naeem
// typed in himself ("No delivery (hand delivered)") — website checkout only
// ever uses the other two; included here so a saved Order's real
// delivery_zone (including a manual one) can round-trip through
// OrderSnapshot/DeliveryZoneOption (see OrderDetailSheet's toOrderSnapshot)
// without a separate parallel type.
export type DeliveryZoneId = 'inside_dhaka' | 'outside_dhaka' | 'hand_delivered';

export interface DeliveryZoneOption {
  id: DeliveryZoneId;
  label: string;
  fee: number;
}

/** The only two delivery zones the shop offers. Order also drives display order. */
export const DELIVERY_ZONES: DeliveryZoneOption[] = [
  { id: 'inside_dhaka', label: 'Inside Dhaka', fee: 70 },
  { id: 'outside_dhaka', label: 'Outside Dhaka', fee: 130 },
];

export interface DeliveryAddress {
  fullName: string;
  phone: string;
  division: string;
  district: string;
  thana: string;
  fullAddress: string;
}

export function emptyDeliveryAddress(): DeliveryAddress {
  return { fullName: '', phone: '', division: '', district: '', thana: '', fullAddress: '' };
}

/** A promo code currently applied to the order, plus its computed discount. */
export interface AppliedPromo {
  code: string;
  discountType: PromoCode['discount_type'];
  discountAmount: number;
  /** Taka discount for the current subtotal, already clamped to it. */
  computedDiscount: number;
}

/**
 * A finalized order, captured the instant place_order() succeeds (see
 * OrderSummaryPage). This is what OrderSuccessPage renders and exports — it
 * survives the live cart being cleared once the customer reaches that
 * screen. orderId/orderNumber are the real database order (migration-021);
 * everything else is the snapshot shown alongside them.
 */
export interface OrderSnapshot {
  orderId: string;
  orderNumber: string;
  items: CartItem[];
  /** Batch 81: the bundles in the order (each one row; never split). */
  bundles?: CartBundle[];
  zone: DeliveryZoneOption;
  address: DeliveryAddress;
  promo: AppliedPromo | null;
  subtotal: number;
  discount: number;
  total: number;
  paymentMethod: OrderPaymentMethod;
  bkashTrxId: string | null;
  placedAt: string;
  /** Batch 48: the advance-payment discount (bKash / Nagad) — separate
   *  from `discount` (the promo code's) here; 0 / undefined = none. */
  advanceDiscount?: number;
  /** The rule it was worked out with, for its label. */
  advanceRule?: { type: 'percent' | 'fixed'; value: number } | null;
  /** True once the Order placed animation has played (a reload shows the
   *  final state without playing it again). */
  celebrated?: boolean;
  /** Fix 170: placed without login. */
  guest?: boolean;
  /** Batch 51: something in it was not covered by stock when it was
   *  placed (the "Arriving …" line uses the slower time). */
  buysLater?: boolean;
  /** Batch 60: paid from the customer's wallet (0 / undefined = none). */
  storeWallet?: number;
  /** Why the order-level discount was given (Batch 22) — undefined/null for
   *  a real checkout order (its discount, if any, is always a promo code). */
  orderDiscountReason?: DiscountReason | null;
}
