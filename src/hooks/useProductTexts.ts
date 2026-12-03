import { useEffect, useState } from 'react';
import { knownTexts, loadProductTexts, type ProductTexts } from '../lib/productDetails';
import type { Product, ProductListItem } from '../types';

/**
 * Fix 73.1: the product page's long text (About, How to use, Key
 * ingredients). A full row has it at once; a row from the shared list
 * reads it for this one product. null while it loads (or if the read
 * failed, or no product yet): the page then shows no text sections at all, never empty ones.
 */
export function useProductTexts(product: ProductListItem | Product | null): ProductTexts | null {
  const [loaded, setLoaded] = useState<{ key: string; texts: ProductTexts } | null>(null);
  const key = product ? `${product.id}:${product.updated_at}` : '';
  const known = product ? knownTexts(product) : null;

  useEffect(() => {
    if (!product || knownTexts(product)) return;
    let alive = true;
    void loadProductTexts(product).then((texts) => {
      if (alive && texts) setLoaded({ key, texts });
    });
    return () => {
      alive = false;
    };
    // `product` follows `key` (the product id and its last change).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (known) return known;
  return loaded?.key === key ? loaded.texts : null;
}
