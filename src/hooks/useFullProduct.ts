import { useCallback, useEffect, useState } from 'react';
import { fetchFullProduct } from '../lib/productDetails';
import type { Product } from '../types';

export type FullProductState =
  | { status: 'idle' | 'loading' | 'missing' | 'failed'; product: null }
  | { status: 'ready'; product: Product };

/**
 * Fix 73.1: Edit product works on the product's FULL row (with its long
 * text), read for that one product when the editor opens — the shared list
 * leaves the long text out. The row is read once per opened product, so a
 * later refresh of the list never swaps it under the person typing.
 */
export function useFullProduct(productId: string | null): FullProductState & { retry: () => void } {
  const [state, setState] = useState<FullProductState>({ status: 'idle', product: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (productId === null) {
      setState({ status: 'idle', product: null });
      return;
    }
    let alive = true;
    setState({ status: 'loading', product: null });
    void fetchFullProduct(productId).then(({ product, failed }) => {
      if (!alive) return;
      if (product) setState({ status: 'ready', product });
      else setState({ status: failed ? 'failed' : 'missing', product: null });
    });
    return () => {
      alive = false;
    };
  }, [productId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
