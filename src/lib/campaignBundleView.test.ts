import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ supabase: { rpc: () => Promise.resolve({ data: null, error: null }) } }));

import { bundleView } from './campaignBundleView';
import type { CampaignBundle } from './campaignBundles';
import type { ProductListItem, ProductVariant } from '../types';

function product(id: string, over: Partial<ProductListItem> = {}): ProductListItem {
  return {
    id,
    name: `Product ${id}`,
    retail_price: 1000,
    offer_price: 900,
    is_active: true,
    stock_status: 'in_stock',
    stock_quantity: 5,
    keep_selling: false,
    size: '250 ml',
    image_urls: [],
    image_urls_thumb: [`thumb-${id}`],
    ...over,
  } as ProductListItem;
}

function variant(id: string, productId: string, over: Partial<ProductVariant> = {}): ProductVariant {
  return {
    id,
    product_id: productId,
    region: '',
    size: '500 ml',
    retail_price: 1600,
    offer_price: 1500,
    in_stock: true,
    stock_quantity: 3,
    image_url: null,
    image_url_thumb: `thumb-${id}`,
    ...over,
  } as ProductVariant;
}

const bundle = (items: CampaignBundle['items']): CampaignBundle => ({ id: 'b', campaign_id: 'c', name: 'Duo', bundle_price: 2000, is_live: false, items });

describe('bundleView', () => {
  it('names a chosen size, uses its photo and price, and is in stock', () => {
    const products = [product('p1'), product('p2')];
    const sizes: Record<string, ProductVariant[]> = { p2: [variant('v2', 'p2')] };
    const view = bundleView(
      bundle([
        { product_id: 'p1', variant_id: null, quantity: 1 },
        { product_id: 'p2', variant_id: 'v2', quantity: 1 },
      ]),
      products,
      (id) => sizes[id] ?? []
    );
    expect(view?.lines.map((l) => l.name)).toEqual(['Product p1', 'Product p2 (500 ml)']);
    expect(view?.lines.map((l) => l.imageUrl)).toEqual(['thumb-p1', 'thumb-v2']);
    expect(view?.separateTotal).toBe(900 + 1500);
    expect(view?.inStock).toBe(true);
  });

  it('is out of stock when any one product (or size) is', () => {
    const sizes: Record<string, ProductVariant[]> = { p2: [variant('v2', 'p2', { stock_quantity: 0, in_stock: false })] };
    const view = bundleView(
      bundle([
        { product_id: 'p1', variant_id: null, quantity: 1 },
        { product_id: 'p2', variant_id: 'v2', quantity: 1 },
      ]),
      [product('p1'), product('p2')],
      (id) => sizes[id] ?? []
    );
    expect(view?.inStock).toBe(false);
  });

  it('needs enough stock for the quantity; keep selling always has stock', () => {
    const items = [
      { product_id: 'p1', variant_id: null, quantity: 3 },
      { product_id: 'p2', variant_id: null, quantity: 1 },
    ];
    expect(bundleView(bundle(items), [product('p1', { stock_quantity: 2 }), product('p2')], () => [])?.inStock).toBe(false);
    expect(bundleView(bundle(items), [product('p1', { stock_quantity: 0, keep_selling: true }), product('p2')], () => [])?.inStock).toBe(true);
  });

  it('is not shown when a product or size is no longer in the shop', () => {
    const items = [
      { product_id: 'p1', variant_id: null, quantity: 1 },
      { product_id: 'p2', variant_id: 'gone', quantity: 1 },
    ];
    expect(bundleView(bundle(items), [product('p1'), product('p2')], () => [])).toBeNull();
    expect(bundleView(bundle(items.slice(0, 1).concat({ product_id: 'p3', variant_id: null, quantity: 1 })), [product('p1')], () => [])).toBeNull();
    expect(bundleView(bundle(items.slice(0, 1).concat({ product_id: 'p2', variant_id: null, quantity: 1 })), [product('p1'), product('p2', { is_active: false })], () => [])).toBeNull();
  });
});
