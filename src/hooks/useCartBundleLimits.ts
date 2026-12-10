import { useCallback } from 'react';
import { useCart, type CartBundle } from '../contexts/CartContext';
import { useProducts } from '../contexts/ProductContext';
import { bundleRoom } from '../lib/cartBundles';
import { useSellLimit } from './useSellLimit';

/**
 * Batch 81: the most of one bundle the cart may hold: every product in it
 * stops at the order limit and its stock (the same rule as a product card),
 * counted together with the same product in loose lines and other bundles.
 */
export function useCartBundleLimits(): { bundleMax: (bundle: CartBundle) => number } {
  const { items, bundles } = useCart();
  const { products, variantsFor } = useProducts();
  const sell = useSellLimit();

  const bundleMax = useCallback(
    (bundle: CartBundle) =>
      bundleRoom(bundle, items, bundles, (productId, variantId) => {
        const product = products.find((p) => p.id === productId);
        if (!product) return 0;
        const variant = variantId === null ? null : variantsFor(productId).find((v) => v.id === variantId) ?? null;
        return sell.maxFor(sell.factsFor(product, variant));
      }).max,
    [items, bundles, products, variantsFor, sell]
  );

  return { bundleMax };
}
