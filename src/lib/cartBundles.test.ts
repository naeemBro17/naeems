import { describe, expect, it } from 'vitest';
import {
  bundleLineSaving,
  bundlePayload,
  bundlePieces,
  bundleProblemText,
  bundleRoom,
  bundleUnitsOf,
  bundlesCoveredByStock,
  bundlesSubtotal,
  groupOrderLines,
  liveBundleProblem,
  normalizeCartBundle,
  withBundleAdded,
  withBundleQuantity,
  withBundleRestored,
  type CartBundle,
} from './cartBundles';
import type { CampaignBundle } from './campaignBundles';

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
    { productId: 'p3', variantId: 'v3', name: 'Hair Mask', label: '500 ml' },
  ],
};
const DUO: CartBundle = {
  bundleId: 'b-duo',
  campaignId: 'c-1',
  name: 'Duo',
  quantity: 2,
  priceAtAdd: 2800,
  separateAtAdd: 2998,
  lines: [
    { productId: 'p1', variantId: null, name: 'Shampoo', label: null },
    { productId: 'p4', variantId: null, name: 'Serum', label: null },
  ],
};

describe('storage', () => {
  it('reads a saved bundle back', () => {
    expect(normalizeCartBundle(JSON.parse(JSON.stringify(HAIR)))).toEqual(HAIR);
  });
  it('drops anything that is not a whole bundle', () => {
    expect(normalizeCartBundle(null)).toBeNull();
    expect(normalizeCartBundle({ ...HAIR, quantity: 0 })).toBeNull();
    expect(normalizeCartBundle({ ...HAIR, priceAtAdd: '4199' })).toBeNull();
    expect(normalizeCartBundle({ ...HAIR, lines: [HAIR.lines[0]] })).toBeNull();
    expect(normalizeCartBundle({ ...HAIR, lines: [{ productId: 'p1' }, HAIR.lines[1]] })).toBeNull();
  });
});

describe('add, change, remove, undo', () => {
  it('adds a new bundle, and the same bundle again adds its quantity', () => {
    const one = withBundleAdded([], HAIR);
    expect(one).toEqual([HAIR]);
    const two = withBundleAdded(one, HAIR);
    expect(two).toHaveLength(1);
    expect(two[0].quantity).toBe(2);
  });
  it('sets a quantity; 0 or less removes the bundle', () => {
    expect(withBundleQuantity([HAIR, DUO], 'b-hair', 3)[0].quantity).toBe(3);
    expect(withBundleQuantity([HAIR, DUO], 'b-hair', 0)).toEqual([DUO]);
    expect(withBundleQuantity([HAIR, DUO], 'b-duo', -1)).toEqual([HAIR]);
  });
  it('undo puts a removed bundle back at its place, as it was', () => {
    expect(withBundleRestored([DUO], HAIR, 0)).toEqual([HAIR, DUO]);
    expect(withBundleRestored([DUO], HAIR, 5)).toEqual([DUO, HAIR]);
    // Added again meanwhile: undo restores the removed one, not a second copy.
    expect(withBundleRestored([DUO, { ...HAIR, quantity: 4 }], HAIR, 0)).toEqual([HAIR, DUO]);
  });
});

describe('counts and money', () => {
  it('a bundle of 3 counts 3 pieces per bundle', () => {
    expect(bundlePieces([HAIR])).toBe(3);
    expect(bundlePieces([HAIR, DUO])).toBe(3 + 4);
  });
  it('the subtotal is the bundle price times how many', () => {
    expect(bundlesSubtotal([HAIR, DUO])).toBe(4199 + 5600);
  });
  it('You save is what the products cost separately minus the bundle price', () => {
    expect(bundleLineSaving(HAIR)).toBe(298);
    expect(bundleLineSaving(DUO)).toBe(396);
    expect(bundleLineSaving({ ...HAIR, separateAtAdd: 4000 })).toBe(0);
  });
  it('the order gets only the bundle id and how many, never a price', () => {
    expect(bundlePayload([HAIR, DUO])).toEqual([
      { bundle_id: 'b-hair', quantity: 1 },
      { bundle_id: 'b-duo', quantity: 2 },
    ]);
    expect(bundlePayload([])).toEqual([]);
  });
  it('problem texts are exactly the agreed words', () => {
    expect(bundleProblemText('sold-out')).toBe('Sold out. Remove this bundle to continue.');
    expect(bundleProblemText('gone')).toBe('This bundle is no longer available. Remove it to continue.');
  });
});

describe('limits (bundle and loose units counted together)', () => {
  it('counts a product across bundles; the product itself and its own size are one', () => {
    expect(bundleUnitsOf([HAIR, DUO], { productId: 'p1', variantId: null })).toBe(3);
    expect(bundleUnitsOf([HAIR, DUO], { productId: 'p1', variantId: 'p1' })).toBe(3);
    expect(bundleUnitsOf([HAIR, DUO], { productId: 'p1', variantId: null }, 'b-duo')).toBe(1);
    expect(bundleUnitsOf([HAIR], { productId: 'p3', variantId: null })).toBe(0);
  });
  it('room = the tightest product: limit minus loose units minus other bundles', () => {
    const cap = () => 4;
    expect(bundleRoom(HAIR, [], [], cap).max).toBe(4);
    // 3 loose Shampoo: one bundle more fits.
    expect(bundleRoom(HAIR, [{ productId: 'p1', variantId: null, quantity: 3 }], [], cap)).toEqual({ max: 1, binding: 0 });
    // Duo x2 also holds 2 Shampoo.
    expect(bundleRoom(HAIR, [{ productId: 'p1', variantId: null, quantity: 1 }], [HAIR, DUO], cap).max).toBe(1);
  });
  it('stock lower than the limit sets the room; none left is 0', () => {
    const cap = (productId: string) => (productId === 'p2' ? 2 : 4);
    expect(bundleRoom(HAIR, [], [], cap)).toEqual({ max: 2, binding: 1 });
    expect(bundleRoom(HAIR, [{ productId: 'p2', variantId: null, quantity: 2 }], [], cap).max).toBe(0);
  });
});

describe('live stock', () => {
  it('loose lines keep their stock first; a bundle is lowered to what is left', () => {
    const changes = bundlesCoveredByStock([{ ...HAIR, quantity: 3 }], [{ productId: 'p1', variantId: null, quantity: 2 }], (p) =>
      p === 'p1' ? 4 : null
    );
    expect(changes).toEqual([{ bundleId: 'b-hair', name: 'Hair Care Bundle', available: 2 }]);
  });
  it('none left: available 0 (sold out); enough: no change', () => {
    expect(bundlesCoveredByStock([HAIR], [], (p) => (p === 'p3' ? 0 : null))).toEqual([
      { bundleId: 'b-hair', name: 'Hair Care Bundle', available: 0 },
    ]);
    expect(bundlesCoveredByStock([HAIR], [], () => 10)).toEqual([]);
  });
  it('two bundles sharing a product share its stock, in cart order', () => {
    const changes = bundlesCoveredByStock([HAIR, DUO], [], (p) => (p === 'p1' ? 2 : null));
    expect(changes).toEqual([{ bundleId: 'b-duo', name: 'Duo', available: 1 }]);
  });
});

describe('live bundle check', () => {
  const live: CampaignBundle = {
    id: 'b-hair',
    campaign_id: 'c-1',
    name: 'Hair Care Bundle',
    bundle_price: 4199,
    is_live: true,
    items: [
      { product_id: 'p1', variant_id: null, quantity: 1 },
      { product_id: 'p2', variant_id: null, quantity: 1 },
      { product_id: 'p3', variant_id: 'v3', quantity: 1 },
    ],
  };
  it('the same bundle is fine', () => {
    expect(liveBundleProblem(HAIR, [live])).toBeNull();
  });
  it('gone, switched off, new price or new products: no longer available', () => {
    expect(liveBundleProblem(HAIR, [])).toBe('gone');
    expect(liveBundleProblem(HAIR, [{ ...live, is_live: false }])).toBe('gone');
    expect(liveBundleProblem(HAIR, [{ ...live, bundle_price: 3999 }])).toBe('gone');
    expect(liveBundleProblem(HAIR, [{ ...live, items: live.items.slice(0, 2) }])).toBe('gone');
    expect(liveBundleProblem(HAIR, [{ ...live, items: [live.items[1], live.items[0], live.items[2]] }])).toBe('gone');
  });
});

describe('saved orders: one row per bundle', () => {
  const line = (id: string, total: number, quantity: number, bundle: string | null, name: string | null) => ({
    id,
    line_total: total,
    quantity,
    bundle_id: bundle,
    bundle_name: name,
  });
  it('lines of one bundle become one row at the first line\'s place, total = sum', () => {
    const groups = groupOrderLines([
      line('a', 1000, 1, null, null),
      line('b', 2800, 2, 'B1', 'Hair Care Bundle'),
      line('c', 2800, 2, 'B1', 'Hair Care Bundle'),
      line('d', 2798, 2, 'B1', 'Hair Care Bundle'),
      line('e', 500, 1, null, null),
    ]);
    expect(groups.map((g) => g.kind)).toEqual(['line', 'bundle', 'line']);
    const b = groups[1];
    if (b.kind !== 'bundle') throw new Error('expected a bundle');
    expect(b).toMatchObject({ name: 'Hair Care Bundle', quantity: 2, total: 8398 });
    expect(b.lines.map((l) => l.id)).toEqual(['b', 'c', 'd']);
  });
  it('a deleted bundle (id emptied, name kept) still groups by its name', () => {
    const groups = groupOrderLines([line('a', 1400, 1, null, 'Duo'), line('b', 1399, 1, null, 'Duo')]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: 'bundle', total: 2799 });
  });
  it('old orders (no bundle fields at all) stay exactly as they were', () => {
    const old = [{ id: 'a', line_total: 100, quantity: 1 }, { id: 'b', line_total: 200, quantity: 2 }];
    expect(groupOrderLines(old)).toEqual([
      { kind: 'line', line: old[0] },
      { kind: 'line', line: old[1] },
    ]);
  });
});
