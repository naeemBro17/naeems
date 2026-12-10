import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CartProvider, useCart, type CartBundle } from './CartContext';
import { BUNDLES_KEY } from '../lib/cartBundles';

// Batch 81: the cart context's bundle functions (names fixed by the batch).

const HAIR: CartBundle = {
  bundleId: 'b-hair',
  campaignId: 'c-1',
  name: 'Hair Care Bundle',
  quantity: 1,
  priceAtAdd: 4199,
  separateAtAdd: 4497,
  lines: [
    { productId: 'p1', variantId: null, name: 'Shampoo', label: null },
    { productId: 'p2', variantId: null, name: 'Conditioner', label: null },
    { productId: 'p3', variantId: null, name: 'Hair Mask', label: null },
  ],
};
const DUO: CartBundle = { ...HAIR, bundleId: 'b-duo', name: 'Duo', priceAtAdd: 2800, separateAtAdd: 2998, lines: HAIR.lines.slice(0, 2) };

type Cart = ReturnType<typeof useCart>;
let cart: Cart | null = null;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Probe() {
  cart = useCart();
  return null;
}

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <CartProvider>
        <Probe />
      </CartProvider>
    );
  });
}

function now(): Cart {
  if (!cart) throw new Error('not mounted');
  return cart;
}

beforeEach(() => {
  localStorage.clear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  if (container) document.body.removeChild(container);
  root = null;
  container = null;
  cart = null;
});

describe('CartContext bundles', () => {
  it('addBundle adds one locked card; the same bundle again raises its quantity', () => {
    mount();
    act(() => now().addBundle(HAIR));
    act(() => now().addBundle(HAIR));
    expect(now().bundles).toHaveLength(1);
    expect(now().bundles[0].quantity).toBe(2);
    expect(now().items).toEqual([]);
  });

  it('itemCount counts every product of a bundle; subtotal adds the bundle price', () => {
    mount();
    act(() => now().addItem('loose', 500));
    act(() => now().addBundle(HAIR));
    expect(now().itemCount).toBe(1 + 3);
    expect(now().subtotal).toBe(500 + 4199);
  });

  it('updateBundleQuantity changes how many; 0 removes it', () => {
    mount();
    act(() => now().addBundle(HAIR));
    act(() => now().updateBundleQuantity('b-hair', 3));
    expect(now().bundles[0].quantity).toBe(3);
    act(() => now().updateBundleQuantity('b-hair', 0));
    expect(now().bundles).toEqual([]);
    expect(now().lastRemoved?.bundle?.bundleId).toBe('b-hair');
  });

  it('removeBundle offers Undo, which puts it back at the same place', () => {
    mount();
    act(() => now().addBundle(HAIR));
    act(() => now().addBundle(DUO));
    act(() => now().removeBundle('b-hair'));
    expect(now().bundles.map((b) => b.bundleId)).toEqual(['b-duo']);
    act(() => now().undoRemove());
    expect(now().bundles.map((b) => b.bundleId)).toEqual(['b-hair', 'b-duo']);
    expect(now().lastRemoved).toBeNull();
  });

  it('a loose line removal still undoes as before', () => {
    mount();
    act(() => now().addItem('a', 100));
    act(() => now().addItem('b', 200));
    act(() => now().removeItem('a'));
    act(() => now().undoRemove());
    expect(now().items.map((i) => i.productId)).toEqual(['a', 'b']);
  });

  it('clearCart empties loose lines AND bundles', () => {
    mount();
    act(() => now().addItem('a', 100));
    act(() => now().addBundle(HAIR));
    act(() => now().clearCart());
    expect(now().items).toEqual([]);
    expect(now().bundles).toEqual([]);
    expect(now().itemCount).toBe(0);
  });

  it('bundles are saved under their own key; the old nph_cart key keeps only loose lines', () => {
    mount();
    act(() => now().addItem('a', 100));
    act(() => now().addBundle(HAIR));
    expect(JSON.parse(localStorage.getItem('nph_cart') ?? '[]')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(BUNDLES_KEY) ?? '[]')[0].bundleId).toBe('b-hair');
    act(() => root?.unmount());
    root = null;
    document.body.removeChild(container as HTMLDivElement);
    container = null;
    mount();
    expect(now().bundles[0].name).toBe('Hair Care Bundle');
    expect(now().items).toHaveLength(1);
  });

  it('an old saved cart with no bundle key loads exactly as before', () => {
    localStorage.setItem('nph_cart', JSON.stringify([{ productId: 'a', variantId: null, variantLabel: null, quantity: 2, priceAtAdd: 300 }]));
    mount();
    expect(now().items).toEqual([{ productId: 'a', variantId: null, variantLabel: null, quantity: 2, priceAtAdd: 300 }]);
    expect(now().bundles).toEqual([]);
    expect(now().itemCount).toBe(2);
  });

  it('stock: a bundle is lowered (in the message) or kept as sold out until removed', () => {
    mount();
    act(() => now().addBundle({ ...HAIR, quantity: 3 }));
    act(() => now().addBundle(DUO));
    act(() =>
      now().applyStockChanges([], [
        { bundleId: 'b-hair', name: 'Hair Care Bundle', available: 1 },
        { bundleId: 'b-duo', name: 'Duo', available: 0 },
      ])
    );
    expect(now().bundles.find((b) => b.bundleId === 'b-hair')?.quantity).toBe(1);
    expect(now().bundles.find((b) => b.bundleId === 'b-duo')?.quantity).toBe(1);
    expect(now().bundleProblems).toEqual({ 'b-duo': 'sold-out' });
    expect(now().stockNotice?.map((c) => c.name)).toEqual(['Hair Care Bundle']);
    act(() => now().removeBundle('b-duo'));
    expect(now().bundleProblems).toEqual({});
  });

  it('markBundlesGone marks the ended bundles (and only the latest check counts)', () => {
    mount();
    act(() => now().addBundle(HAIR));
    act(() => now().addBundle(DUO));
    act(() => now().markBundlesGone(['b-hair']));
    expect(now().bundleProblems).toEqual({ 'b-hair': 'gone' });
    act(() => now().markBundlesGone(['b-duo']));
    expect(now().bundleProblems).toEqual({ 'b-duo': 'gone' });
  });
});
