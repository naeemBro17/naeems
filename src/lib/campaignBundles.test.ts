import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ supabase: { rpc: () => Promise.resolve({ data: null, error: null }) } }));

import { bundleProblem, bundleSaving, bundleSeparateTotal, parseBundles } from './campaignBundles';

const item = (product_id: string, variant_id: string | null = null, quantity: unknown = 1) => ({ product_id, variant_id, quantity });
const raw = (over: Record<string, unknown>) => ({
  id: 'b1',
  campaign_id: 'c1',
  name: 'Hair Care Bundle',
  bundle_price: '4199.00',
  is_live: false,
  items: [item('p1'), item('p2'), item('p3', 'v3')],
  ...over,
});

describe('parseBundles', () => {
  it('reads a good bundle, numbers as strings included', () => {
    const [b] = parseBundles([raw({})]);
    expect(b.bundle_price).toBe(4199);
    expect(b.is_live).toBe(false);
    expect(b.items).toEqual([
      { product_id: 'p1', variant_id: null, quantity: 1 },
      { product_id: 'p2', variant_id: null, quantity: 1 },
      { product_id: 'p3', variant_id: 'v3', quantity: 1 },
    ]);
  });

  it('drops bundles with fewer than 2 items', () => {
    expect(parseBundles([raw({ items: [item('p1')] }), raw({ id: 'b2', items: [] }), raw({ id: 'b3', items: null })])).toEqual([]);
  });

  it('drops rows with a bad price', () => {
    const out = parseBundles([raw({ bundle_price: 0 }), raw({ id: 'b2', bundle_price: -5 }), raw({ id: 'b3', bundle_price: 'abc' }), raw({ id: 'b4' })]);
    expect(out.map((b) => b.id)).toEqual(['b4']);
  });

  it('ignores anything that is not a list, and broken rows', () => {
    expect(parseBundles(null)).toEqual([]);
    expect(parseBundles({})).toEqual([]);
    expect(parseBundles([null, 3, raw({ id: 7 })])).toEqual([]);
  });

  it('never lets a quantity fall below 1', () => {
    const [b] = parseBundles([raw({ items: [item('p1', null, 0), item('p2', null, 'x'), item('p3', null, 2)] })]);
    expect(b.items.map((i) => i.quantity)).toEqual([1, 1, 2]);
  });
});

describe('bundleSeparateTotal', () => {
  it('adds each line at the price the pricer gives, times its quantity', () => {
    const lines = [
      { product_id: 'p1', variant_id: null, quantity: 1, retail: 1800, offer: 1499 },
      { product_id: 'p2', variant_id: null, quantity: 2, retail: 1800, offer: 1499 },
    ];
    expect(bundleSeparateTotal(lines, (_p, _v, _r, offer) => offer ?? 0)).toBe(4497);
  });

  it('uses the shop price by default (no live campaign: the offer)', () => {
    expect(bundleSeparateTotal([{ product_id: 'p1', variant_id: null, quantity: 1, retail: 1800, offer: 1499 }])).toBe(1499);
  });
});

describe('bundleSaving', () => {
  it('is what the customer saves, rounded', () => {
    expect(bundleSaving(4497, 4199)).toBe(298);
  });

  it('never goes below 0', () => {
    expect(bundleSaving(4000, 4199)).toBe(0);
    expect(bundleSaving(4199, 4199)).toBe(0);
  });
});

describe('bundleProblem', () => {
  it('finds a missing name', () => {
    expect(bundleProblem('   ', 3, 4199, 4497)).toBe('name');
  });

  it('finds too few items', () => {
    expect(bundleProblem('Hair Care', 1, 4199, 4497)).toBe('few-items');
  });

  it('finds a missing or bad price', () => {
    expect(bundleProblem('Hair Care', 3, 0, 4497)).toBe('price');
    expect(bundleProblem('Hair Care', 3, Number.NaN, 4497)).toBe('price');
  });

  it('finds a price that is not cheaper than buying separately', () => {
    expect(bundleProblem('Hair Care', 3, 4497, 4497)).toBe('not-cheaper');
    expect(bundleProblem('Hair Care', 3, 5000, 4497)).toBe('not-cheaper');
  });

  it('is null for a good bundle', () => {
    expect(bundleProblem('Hair Care', 3, 4199, 4497)).toBeNull();
  });
});
