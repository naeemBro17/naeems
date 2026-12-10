import { useCallback, useEffect, useRef } from 'react';
import { useCart } from '../contexts/CartContext';
import { fetchLiveStock, lineKey, stockChanges, type StockLine } from '../lib/cartStock';
import { bundlesCoveredByStock } from '../lib/cartBundles';

/**
 * Batch 33 Part 3: re-reads the live stock for the cart when the page opens
 * (the cart page, and the order summary before the final step), and on
 * demand after an order is refused for stock. Any line that asks for more
 * than is left is lowered or removed, and the "just sold out" message shows.
 * `recheck` resolves true when the cart had to change.
 *
 * Batch 81: bundles share the same stock. Loose lines are corrected exactly
 * as before; a bundle gets what the loose lines leave (lowered, or kept as
 * sold out when none is left).
 */
export function useCartStockCheck(): { recheck: () => Promise<boolean> } {
  const { items, bundles, applyStockChanges } = useCart();
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const bundlesRef = useRef(bundles);
  bundlesRef.current = bundles;

  const recheck = useCallback(async () => {
    const lines: StockLine[] = itemsRef.current.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
    }));
    const cartBundles = bundlesRef.current;
    const bundleLines: StockLine[] = cartBundles.flatMap((b) =>
      b.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: b.quantity }))
    );
    if (lines.length === 0 && bundleLines.length === 0) return false;
    const live = await fetchLiveStock([...lines, ...bundleLines]);
    if (!live) return false;
    const changes = stockChanges(lines, live);
    const looseAfter = lines.map((l) => {
      const change = changes.find((c) => c.productId === l.productId && c.variantId === l.variantId);
      return change ? { ...l, quantity: Math.min(l.quantity, change.available) } : l;
    });
    const bundleChanges = bundlesCoveredByStock(cartBundles, looseAfter, (productId, variantId) => {
      const stock = live.get(lineKey(productId, variantId));
      return stock ? stock.available : null;
    });
    if (changes.length === 0 && bundleChanges.length === 0) return false;
    applyStockChanges(changes, bundleChanges);
    return true;
  }, [applyStockChanges]);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  return { recheck };
}
