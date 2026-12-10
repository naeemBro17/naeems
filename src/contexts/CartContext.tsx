import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { StockChange } from '../lib/cartStock';
import { campaignOfProduct } from '../lib/campaigns';
import {
  BUNDLES_KEY,
  bundlePieces,
  bundlesSubtotal,
  loadCartBundles,
  withBundleAdded,
  withBundleQuantity,
  withBundleRestored,
  type CartBundle,
  type CartBundleProblem,
} from '../lib/cartBundles';

export type { CartBundle, CartBundleLine, CartBundleProblem } from '../lib/cartBundles';

/** One line item: a product id, how many, and the unit price it was added at.
 *  variantId is null for a product with no variants; two lines for the same
 *  product but different variants stay separate rows in the cart. */
export interface CartItem {
  productId: string;
  variantId: string | null;
  /** Snapshot label ("AU · 340g") so the cart/summary/WhatsApp text can show
   *  which variant was chosen without needing the variant to still exist. */
  variantLabel: string | null;
  quantity: number;
  /** Price per unit at the moment it was added, so a later price change on the
   *  product does not retroactively change what's already in the cart. */
  priceAtAdd: number;
  /** Batch 66: the live campaign the product was in when it was added. When
   *  that sale is over, the line costs the normal price again (what the
   *  database charges), not the sale price it was added at. */
  saleCampaignId?: string | null;
}

/** The one variant field addItem/removeItem/updateQuantity take, when the
 *  line is for a specific product variant rather than the product itself. */
export interface CartLineVariant {
  id: string;
  label: string;
}

/** The line most recently removed from the cart (Batch 29 Part 4), kept so
 *  the "Removed · Undo" toast can put it back exactly: same product, option,
 *  quantity and position. `id` is new for every removal, so a later removal
 *  replaces the toast (only the latest can be undone). Batch 81: a removed
 *  bundle comes back the same way (`bundle` instead of `item`; `index` is
 *  then its place among the bundles). */
export type RemovedCartLine =
  | { id: number; item: CartItem; bundle?: undefined; index: number }
  | { id: number; item?: undefined; bundle: CartBundle; index: number };

/** Batch 81: a bundle the live stock no longer fully covers. */
export interface BundleStockChange {
  bundleId: string;
  name: string;
  /** Whole bundles the stock still covers; 0 = sold out. */
  available: number;
}

interface CartContextValue {
  items: CartItem[];
  /** Adds `quantity` units (default 1) of a product (optionally a specific
   *  variant), or increases that exact product+variant line if present. */
  addItem: (
    productId: string,
    price: number,
    variant?: CartLineVariant | null,
    quantity?: number
  ) => void;
  removeItem: (productId: string, variantId?: string | null) => void;
  /** Removes the item when quantity drops to 0 or below. */
  updateQuantity: (productId: string, quantity: number, variantId?: string | null) => void;
  clearCart: () => void;
  /** The latest removed line, until it's undone, dismissed or replaced. */
  lastRemoved: RemovedCartLine | null;
  /** Puts the latest removed line back where it was. */
  undoRemove: () => void;
  /** Forgets the latest removed line (the Undo toast timed out). */
  dismissRemoved: () => void;
  /** The variant id of the line most recently added for a product this
   *  session (null = the product itself), or undefined when none was — lets
   *  a card's stepper follow the option the shopper just picked. */
  lastVariantFor: (productId: string) => string | null | undefined;
  /** Batch 33: lowers lines to what is left and removes sold-out ones in
   *  one step (no Undo — the shop changed them, not the shopper), and keeps
   *  the changes for the "just sold out" message. */
  applyStockChanges: (changes: StockChange[], bundleChanges?: readonly BundleStockChange[]) => void;
  /** The last stock changes, until the message is closed or an order is
   *  placed. Shown on the cart and order summary. */
  stockNotice: StockChange[] | null;
  dismissStockNotice: () => void;
  /** Batch 81: bundles, each one locked card (own list, own storage key). */
  bundles: CartBundle[];
  /** The same bundleId again increases its quantity. */
  addBundle: (bundle: CartBundle) => void;
  /** 0 or less removes it (with Undo, like a loose line). */
  updateBundleQuantity: (bundleId: string, quantity: number) => void;
  removeBundle: (bundleId: string) => void;
  /** Bundles that cannot be bought right now (sold out, or no longer
   *  sold), from the last live check. They stay in the cart, with the
   *  problem shown, until removed. */
  bundleProblems: Readonly<Record<string, CartBundleProblem>>;
  /** Replaces the 'gone' problems with these bundle ids (the last live check). */
  markBundlesGone: (bundleIds: readonly string[]) => void;
  /** Total units across all line items (a bundle of 3 counts 3 per unit). */
  itemCount: number;
  subtotal: number;
}

const CART_KEY = 'nph_cart';

const CartContext = createContext<CartContextValue | null>(null);

function isCartItem(value: unknown): value is CartItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.productId === 'string' &&
    typeof item.quantity === 'number' &&
    typeof item.priceAtAdd === 'number' &&
    (item.variantId === null || typeof item.variantId === 'string') &&
    (item.variantLabel === null || typeof item.variantLabel === 'string')
  );
}

/** Cart rows saved before variants existed have no variantId/variantLabel
 *  fields at all — treat that as "no variant" rather than dropping the row. */
function normalizeCartItem(raw: unknown): CartItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.productId !== 'string' || typeof item.quantity !== 'number') return null;
  if (typeof item.priceAtAdd !== 'number') return null;
  const candidate: CartItem = {
    productId: item.productId,
    quantity: item.quantity,
    priceAtAdd: item.priceAtAdd,
    variantId: typeof item.variantId === 'string' ? item.variantId : null,
    variantLabel: typeof item.variantLabel === 'string' ? item.variantLabel : null,
    // Only on a line added during a sale (other lines keep their old shape).
    ...(typeof item.saleCampaignId === 'string' ? { saleCampaignId: item.saleCampaignId } : {}),
  };
  return isCartItem(candidate) ? candidate : null;
}

function sameLine(item: CartItem, productId: string, variantId: string | null): boolean {
  return item.productId === productId && item.variantId === variantId;
}

function loadCart(): CartItem[] {
  try {
    const raw = localStorage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeCartItem)
      .filter((item): item is CartItem => item !== null);
  } catch {
    return [];
  }
}

/**
 * Cart state for the upcoming checkout flow. Persisted to localStorage so it
 * survives a reload; this provider only holds the data — the checkout pages
 * that consume it are built in a later session.
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(loadCart);
  const [lastVariants, setLastVariants] = useState<Record<string, string | null>>({});
  const [lastRemoved, setLastRemoved] = useState<RemovedCartLine | null>(null);
  const [stockNotice, setStockNotice] = useState<StockChange[] | null>(null);
  const [bundles, setBundles] = useState<CartBundle[]>(loadCartBundles);
  const [bundleProblems, setBundleProblems] = useState<Record<string, CartBundleProblem>>({});
  // The cart as last rendered — read (outside any state updater, which
  // StrictMode runs twice) to remember a line just before it's removed.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const bundlesRef = useRef(bundles);
  bundlesRef.current = bundles;
  const removalIdRef = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(items));
    } catch {
      // Non-persistent, but the cart still works for this session.
    }
  }, [items]);

  useEffect(() => {
    try {
      if (bundles.length === 0) localStorage.removeItem(BUNDLES_KEY);
      else localStorage.setItem(BUNDLES_KEY, JSON.stringify(bundles));
    } catch {
      // Non-persistent, but the cart still works for this session.
    }
  }, [bundles]);

  const addItem = useCallback(
    (productId: string, price: number, variant?: CartLineVariant | null, quantity = 1) => {
      const variantId = variant?.id ?? null;
      const units = Math.max(1, Math.floor(quantity));
      // Batch 66: remembered only when the product is in a live campaign.
      const saleId = campaignOfProduct(productId)?.id ?? null;
      setLastVariants((prev) =>
        prev[productId] === variantId ? prev : { ...prev, [productId]: variantId }
      );
      setItems((prev) => {
        const existing = prev.find((item) => sameLine(item, productId, variantId));
        if (existing) {
          return prev.map((item) =>
            sameLine(item, productId, variantId)
              ? { ...item, quantity: item.quantity + units }
              : item
          );
        }
        return [
          ...prev,
          {
            productId,
            variantId,
            variantLabel: variant?.label ?? null,
            quantity: units,
            priceAtAdd: price,
            ...(saleId ? { saleCampaignId: saleId } : {}),
          },
        ];
      });
    },
    []
  );

  /** Remembers a line that's about to be removed, for Undo. */
  const rememberRemoval = useCallback((productId: string, variantId: string | null) => {
    const index = itemsRef.current.findIndex((item) => sameLine(item, productId, variantId));
    if (index === -1) return;
    removalIdRef.current += 1;
    setLastRemoved({ id: removalIdRef.current, item: itemsRef.current[index], index });
  }, []);

  const removeItem = useCallback(
    (productId: string, variantId: string | null = null) => {
      rememberRemoval(productId, variantId);
      setItems((prev) => prev.filter((item) => !sameLine(item, productId, variantId)));
    },
    [rememberRemoval]
  );

  const updateQuantity = useCallback(
    (productId: string, quantity: number, variantId: string | null = null) => {
      if (quantity <= 0) rememberRemoval(productId, variantId);
      setItems((prev) => {
        if (quantity <= 0) return prev.filter((item) => !sameLine(item, productId, variantId));
        return prev.map((item) =>
          sameLine(item, productId, variantId) ? { ...item, quantity } : item
        );
      });
    },
    [rememberRemoval]
  );

  const undoRemove = useCallback(() => {
    if (!lastRemoved) return;
    if (lastRemoved.bundle) {
      const { bundle, index } = lastRemoved;
      setBundles((prev) => withBundleRestored(prev, bundle, index));
      setLastRemoved(null);
      return;
    }
    const { item, index } = lastRemoved;
    setItems((prev) => {
      // If the same line was added again meanwhile, Undo still restores the
      // removed line as it was (its quantity, its place) rather than adding.
      const rest = prev.filter((line) => !sameLine(line, item.productId, item.variantId));
      const at = Math.min(index, rest.length);
      return [...rest.slice(0, at), item, ...rest.slice(at)];
    });
    setLastRemoved(null);
  }, [lastRemoved]);

  const dismissRemoved = useCallback(() => setLastRemoved(null), []);

  /** Remembers a bundle that's about to be removed, for Undo. */
  const rememberBundleRemoval = useCallback((bundleId: string) => {
    const index = bundlesRef.current.findIndex((b) => b.bundleId === bundleId);
    if (index === -1) return;
    removalIdRef.current += 1;
    setLastRemoved({ id: removalIdRef.current, bundle: bundlesRef.current[index], index });
  }, []);

  const addBundle = useCallback((bundle: CartBundle) => {
    setBundles((prev) => withBundleAdded(prev, bundle));
  }, []);

  const removeBundle = useCallback(
    (bundleId: string) => {
      rememberBundleRemoval(bundleId);
      setBundles((prev) => withBundleQuantity(prev, bundleId, 0));
      setBundleProblems((prev) => {
        if (!(bundleId in prev)) return prev;
        const next = { ...prev };
        delete next[bundleId];
        return next;
      });
    },
    [rememberBundleRemoval]
  );

  const updateBundleQuantity = useCallback(
    (bundleId: string, quantity: number) => {
      if (quantity <= 0) {
        removeBundle(bundleId);
        return;
      }
      setBundles((prev) => withBundleQuantity(prev, bundleId, quantity));
    },
    [removeBundle]
  );

  const markBundlesGone = useCallback((bundleIds: readonly string[]) => {
    setBundleProblems((prev) => {
      const next: Record<string, CartBundleProblem> = {};
      for (const [id, problem] of Object.entries(prev)) if (problem !== 'gone') next[id] = problem;
      for (const id of bundleIds) next[id] = 'gone';
      return next;
    });
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
    setBundles([]);
    setBundleProblems({});
    setLastRemoved(null);
    setStockNotice(null);
  }, []);

  // Batch 81: bundles too. A bundle the stock covers fewer of is lowered
  // (named in the "just sold out" message); one it no longer covers at all
  // stays in the cart as sold out until it is removed.
  const applyStockChanges = useCallback((changes: StockChange[], bundleChanges: readonly BundleStockChange[] = []) => {
    if (changes.length === 0 && bundleChanges.length === 0) return;
    if (changes.length > 0) {
      setItems((prev) =>
        prev
          .map((item) => {
            const change = changes.find((c) => sameLine(item, c.productId, c.variantId));
            return change ? { ...item, quantity: Math.min(item.quantity, change.available) } : item;
          })
          .filter((item) => item.quantity > 0)
      );
    }
    const lowered = bundleChanges.filter((c) => c.available > 0);
    if (lowered.length > 0) {
      setBundles((prev) =>
        prev.map((b) => {
          const change = lowered.find((c) => c.bundleId === b.bundleId);
          return change ? { ...b, quantity: Math.min(b.quantity, change.available) } : b;
        })
      );
    }
    if (bundleChanges.length > 0) {
      setBundleProblems((prev) => {
        const next = { ...prev };
        for (const c of bundleChanges) if (c.available === 0 && next[c.bundleId] !== 'gone') next[c.bundleId] = 'sold-out';
        return next;
      });
    }
    setLastRemoved(null);
    const notice = [
      ...changes,
      ...lowered.map((c): StockChange => ({ productId: `bundle:${c.bundleId}`, variantId: null, name: c.name, label: null, available: c.available })),
    ];
    if (notice.length > 0) setStockNotice(notice);
  }, []);

  const dismissStockNotice = useCallback(() => setStockNotice(null), []);

  const lastVariantFor = useCallback(
    (productId: string) => (productId in lastVariants ? lastVariants[productId] : undefined),
    [lastVariants]
  );

  const itemCount = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0) + bundlePieces(bundles),
    [items, bundles]
  );
  const subtotal = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity * item.priceAtAdd, 0) + bundlesSubtotal(bundles),
    [items, bundles]
  );

  const value = useMemo(
    () => ({
      items,
      addItem,
      removeItem,
      updateQuantity,
      clearCart,
      lastRemoved,
      undoRemove,
      dismissRemoved,
      lastVariantFor,
      applyStockChanges,
      stockNotice,
      dismissStockNotice,
      bundles,
      addBundle,
      updateBundleQuantity,
      removeBundle,
      bundleProblems,
      markBundlesGone,
      itemCount,
      subtotal,
    }),
    [
      items,
      addItem,
      removeItem,
      updateQuantity,
      clearCart,
      lastRemoved,
      undoRemove,
      dismissRemoved,
      lastVariantFor,
      applyStockChanges,
      stockNotice,
      dismissStockNotice,
      bundles,
      addBundle,
      updateBundleQuantity,
      removeBundle,
      bundleProblems,
      markBundlesGone,
      itemCount,
      subtotal,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return ctx;
}
