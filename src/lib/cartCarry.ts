import type { CartItem } from '../contexts/CartContext';

/**
 * Fix 175: the cart goes along when somebody leaves Messenger's browser for
 * Chrome (two browsers share nothing). Only which product, which option and
 * how many travel in the link; prices always come from the shop itself.
 */
export interface CarriedLine {
  productId: string;
  variantId: string | null;
  label: string | null;
  quantity: number;
}

const KEY = 'nph_carried_cart';
const MAX_LINES = 20;
const MAX_EACH = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function packCart(items: readonly Pick<CartItem, 'productId' | 'variantId' | 'variantLabel' | 'quantity'>[]): string | null {
  if (items.length === 0) return null;
  const rows = items.slice(0, MAX_LINES).map((i) => [i.productId, i.variantId ?? '', i.quantity, i.variantLabel ?? '']);
  const bytes = new TextEncoder().encode(JSON.stringify(rows));
  let raw = '';
  bytes.forEach((b) => {
    raw += String.fromCharCode(b);
  });
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unpackCart(packed: string | null): CarriedLine[] {
  if (!packed || packed.length > 6000) return [];
  try {
    const raw = atob(packed.replace(/-/g, '+').replace(/_/g, '/'));
    const rows: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))));
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, MAX_LINES).flatMap((row): CarriedLine[] => {
      if (!Array.isArray(row)) return [];
      const [productId, variantId, quantity, label] = row as unknown[];
      if (typeof productId !== 'string' || !UUID.test(productId)) return [];
      if (typeof variantId !== 'string' || (variantId !== '' && !UUID.test(variantId))) return [];
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) return [];
      return [
        {
          productId,
          variantId: variantId === '' ? null : variantId,
          label: typeof label === 'string' && label !== '' ? label.slice(0, 80) : null,
          quantity: Math.min(quantity, MAX_EACH),
        },
      ];
    });
  } catch {
    return [];
  }
}

/** Kept until the shop's products are loaded (CartArrival adds them). */
export function keepCarriedCart(packed: string): void {
  try {
    if (unpackCart(packed).length > 0) sessionStorage.setItem(KEY, packed);
  } catch {
    // Without storage the cart simply starts empty, as before.
  }
}

export function takeCarriedCart(): CarriedLine[] {
  try {
    const packed = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return unpackCart(packed);
  } catch {
    return [];
  }
}

export function hasCarriedCart(): boolean {
  try {
    return sessionStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}
