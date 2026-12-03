import { describe, expect, it, vi } from 'vitest';

/* No network in unit tests: a stand-in database that records every write. */
const writes: { table: string; patch: Record<string, unknown> }[] = [];
vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => {
        writes.push({ table, patch });
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }),
  },
}));

import { PRODUCT_LIST_COLUMNS, PRODUCT_LIST_SELECT, PRODUCT_SELECT } from '../contexts/ProductContext';
import { hasLongTexts, knownTexts, longTextPatch, withTexts, LONG_TEXT_FIELDS } from './productDetails';
import { supabase } from './supabase';
import { PRODUCTS_RETURN_AGE_MS, SWR_MAX_AGE_MS, isFresh, productsNeedReturnReload } from './swrCache';
import {
  READ_ONLY_RPCS,
  ShopReadStore,
  cacheSwitchedOff,
  changesShopData,
  isCacheableAnswer,
  isShopRead,
  keptHeaders,
  shopReadKey,
  shopReadsLine,
} from '../../e2e/helpers/shopReadRules';
import type { Product, ProductListItem } from '../types';

/** Every column of the live products_view (checked 3 Dec 2026). */
const VIEW_COLUMNS = [
  'id', 'sku', 'slug', 'name', 'brand', 'category_id', 'retail_price', 'offer_price', 'stock_status', 'stock_quantity',
  'note', 'description', 'how_to_use', 'key_ingredients', 'youtube_url', 'skin_types', 'skin_conditions', 'region',
  'size', 'image_url', 'image_urls', 'image_urls_thumb', 'is_active', 'is_featured', 'created_at', 'updated_at',
  'combined_from_product_id', 'wholesale_price', 'has_wholesale', 'brand_id', 'keep_selling', 'in_hand', 'extra_category_ids',
];

const LONG = ['description', 'how_to_use', 'key_ingredients'];

const full: Product = {
  id: 'P1',
  sku: 'FC-001',
  slug: 'cerave-cleanser',
  name: 'CeraVe Foaming Cleanser',
  brand: 'CeraVe',
  brand_id: 'B1',
  description: '<p>Gentle cleanser for normal to oily skin.</p>',
  category_id: 'C1',
  category: { id: 'C1', name: 'Face Care', slug: 'face-care' },
  retail_price: 1800,
  offer_price: 1650,
  wholesale_price: null,
  stock_status: 'in_stock',
  stock_quantity: 6,
  note: null,
  how_to_use: '<p>Massage onto wet skin, rinse.</p>',
  key_ingredients: '<p>Ceramides, niacinamide.</p>',
  youtube_url: null,
  skin_types: ['Oily'],
  skin_conditions: [],
  region: 'USA',
  size: '236 ml',
  combined_from_product_id: null,
  is_featured: false,
  has_wholesale: false,
  image_url: null,
  image_urls: [],
  image_urls_thumb: [],
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-11-30T10:00:00Z',
  keep_selling: true,
  in_hand: true,
  extra_category_ids: [],
};

/** What the shared list really holds: only the list columns (as the
 *  database returns them for PRODUCT_LIST_SELECT). */
function listRowOf(product: Product): ProductListItem {
  const row: Record<string, unknown> = { category: product.category };
  for (const column of PRODUCT_LIST_COLUMNS) row[column] = product[column];
  return row as unknown as ProductListItem;
}

/* ------------------------------------------- Part 2: the slim list select */

describe('Fix 73.1 Part 2: the shared product list leaves out the long text', () => {
  it('asks for no description, how to use or key ingredients', () => {
    for (const column of LONG) {
      expect(PRODUCT_LIST_SELECT).not.toMatch(new RegExp(`\\b${column}\\b`));
    }
    expect(PRODUCT_LIST_SELECT).not.toContain('*');
    expect(PRODUCT_LIST_SELECT).toContain('category:categories(id, name, slug)');
  });

  it('asks for every OTHER column of products_view (prices, stock, SKU, wholesale, photos)', () => {
    const wanted = VIEW_COLUMNS.filter((c) => !LONG.includes(c)).sort();
    expect([...PRODUCT_LIST_COLUMNS].sort()).toEqual(wanted);
  });

  it('single-product reads still ask for every column', () => {
    expect(PRODUCT_SELECT).toBe('*, category:categories(id, name, slug)');
  });

  it('a list row has no long text; a full row has it', () => {
    expect(hasLongTexts(listRowOf(full))).toBe(false);
    expect(hasLongTexts(full)).toBe(true);
    expect(hasLongTexts({ ...full, description: null, how_to_use: null, key_ingredients: null })).toBe(true);
    expect(knownTexts(listRowOf(full))).toBeNull();
    expect(withTexts(listRowOf(full), { description: 'a', how_to_use: 'b', key_ingredients: 'c' })).toMatchObject({
      description: 'a',
      how_to_use: 'b',
      key_ingredients: 'c',
    });
  });
});

/* ------------------------- Part 2.3: Edit product never saves blank text */

describe('Fix 73.1 Part 2.3: Edit product never blanks the long text', () => {
  /** The editor's form for a product, built the way the editor builds it
   *  (a missing text reads as an empty field). */
  const formOf = (p: ProductListItem | Product) => {
    const texts = p as Partial<Record<(typeof LONG_TEXT_FIELDS)[number], string | null>>;
    return {
      description: texts.description ?? '',
      how_to_use: texts.how_to_use ?? '',
      key_ingredients: texts.key_ingredients ?? '',
    };
  };

  /** The editor's Save: the product update with the long-text patch. */
  const save = async (product: ProductListItem | Product, form: ReturnType<typeof formOf>) => {
    writes.length = 0;
    await supabase
      .from('products')
      .update({ name: product.name, retail_price: product.retail_price, ...longTextPatch(product, form) })
      .eq('id', product.id);
    return writes[0].patch;
  };

  it('loaded from list data only, then saved: the three texts are not written at all', async () => {
    const listRow = listRowOf(full);
    const form = formOf(listRow);
    expect(form).toEqual({ description: '', how_to_use: '', key_ingredients: '' });
    const patch = await save(listRow, form);
    for (const column of LONG) expect(patch).not.toHaveProperty(column);
    expect(patch).toMatchObject({ name: full.name, retail_price: full.retail_price });
  });

  it('a full row saves what the form holds (unchanged text stays the same)', async () => {
    const patch = await save(full, formOf(full));
    expect(patch.description).toBe(full.description);
    expect(patch.how_to_use).toBe(full.how_to_use);
    expect(patch.key_ingredients).toBe(full.key_ingredients);
  });

  it('a full row: text Naeem really cleared is saved as cleared (after the editor asks)', async () => {
    const patch = await save(full, { ...formOf(full), how_to_use: '' });
    expect(patch.how_to_use).toBeNull();
    expect(patch.description).toBe(full.description);
  });

  it('a new product (no row yet) saves all three', () => {
    expect(longTextPatch(null, { description: '<p>New</p>', how_to_use: '', key_ingredients: '' })).toEqual({
      description: '<p>New</p>',
      how_to_use: null,
      key_ingredients: null,
    });
  });
});

/* ------------------------------ Part 3: 5 minutes before a return reload */

describe('Fix 73.1 Part 3: the product list waits 5 minutes before reloading on a return', () => {
  const at = 1_000_000;

  it('is 5 minutes; the other screens keep 60 seconds', () => {
    expect(PRODUCTS_RETURN_AGE_MS).toBe(300_000);
    expect(SWR_MAX_AGE_MS).toBe(60_000);
  });

  it('no reload 2 or 4 minutes later; a reload after 5 minutes', () => {
    expect(productsNeedReturnReload(at, at + 61_000)).toBe(false);
    expect(productsNeedReturnReload(at, at + 4 * 60_000)).toBe(false);
    expect(productsNeedReturnReload(at, at + 300_000)).toBe(true);
    expect(productsNeedReturnReload(at, at + 20 * 60_000)).toBe(true);
    // A screen on the old rule would have reloaded after 61 s.
    expect(isFresh(at, at + 61_000)).toBe(false);
  });

  it('never before the first read; a clock that went back reloads', () => {
    expect(productsNeedReturnReload(0, at)).toBe(false);
    expect(productsNeedReturnReload(at, at - 1000)).toBe(true);
  });
});

/* -------------------------------------- Part 1: the tests' shop-read cache */

describe('Fix 73.1 Part 1: which reads the tests keep', () => {
  const base = 'https://abcdefgh.supabase.co/rest/v1';

  it('keeps only GETs of the five shop-wide tables', () => {
    for (const table of ['products_view', 'product_variants_view', 'categories', 'brands', 'app_settings']) {
      expect(isShopRead('GET', `${base}/${table}?select=*`)).toBe(true);
    }
    expect(isShopRead('HEAD', `${base}/products_view?select=*`)).toBe(false);
    expect(isShopRead('POST', `${base}/products_view`)).toBe(false);
    for (const other of ['orders', 'profiles', 'order_items', 'products', 'customers', 'rpc/admin_shopping_list']) {
      expect(isShopRead('GET', `${base}/${other}?select=*`)).toBe(false);
    }
    // Not Supabase, or Storage: never.
    expect(isShopRead('GET', 'https://example.com/rest/v1/products_view')).toBe(false);
    expect(isShopRead('GET', 'https://abcdefgh.supabase.co/storage/v1/object/public/x/products_view')).toBe(false);
  });

  it('every write, rpc call and sign-in / sign-out forgets; reads do not', () => {
    expect(changesShopData('PATCH', `${base}/products?id=eq.1`)).toBe(true);
    expect(changesShopData('POST', `${base}/rpc/place_order`)).toBe(true);
    expect(changesShopData('DELETE', `${base}/product_variants?id=eq.1`)).toBe(true);
    expect(changesShopData('POST', 'https://abcdefgh.supabase.co/auth/v1/token?grant_type=password')).toBe(true);
    expect(changesShopData('POST', 'https://abcdefgh.supabase.co/auth/v1/logout')).toBe(true);
    expect(changesShopData('GET', `${base}/orders`)).toBe(false);
    expect(changesShopData('HEAD', `${base}/orders`)).toBe(false);
    expect(changesShopData('OPTIONS', `${base}/rpc/place_order`)).toBe(false);
    expect(changesShopData('POST', 'https://abcdefgh.supabase.co/functions/v1/steadfast')).toBe(false);
  });

  it('a read-only (STABLE) database function the shop calls on every page open does not forget', () => {
    for (const fn of ['live_campaigns', 'cart_cover', 'staff_my_role', 'get_combo', 'admin_list_profiles']) {
      expect(READ_ONLY_RPCS.has(fn)).toBe(true);
      expect(changesShopData('POST', `${base}/rpc/${fn}`)).toBe(false);
    }
    // Functions that write (or may) still forget.
    for (const fn of ['place_order', 'store_wallet_seen', 'admin_save_campaign', 'inventory_set_mode', 'admin_restock']) {
      expect(READ_ONLY_RPCS.has(fn)).toBe(false);
      expect(changesShopData('POST', `${base}/rpc/${fn}`)).toBe(true);
    }
  });

  it('the key holds the full address AND who is asking', () => {
    const url = `${base}/products_view?select=*&order=name.asc`;
    const anon = shopReadKey(url, { Authorization: 'Bearer anon', apikey: 'anon' });
    const admin = shopReadKey(url, { authorization: 'Bearer admin-token', apikey: 'anon' });
    expect(anon).not.toBe(admin);
    expect(shopReadKey(url, { authorization: 'Bearer anon', apikey: 'anon' })).toBe(anon);
    expect(shopReadKey(`${url}&is_active=eq.true`, { authorization: 'Bearer anon', apikey: 'anon' })).not.toBe(anon);
    // One row vs a list of rows is a different answer.
    expect(shopReadKey(url, { authorization: 'Bearer anon', apikey: 'anon', accept: 'application/vnd.pgrst.object+json' })).not.toBe(anon);
  });

  it('keeps only a plain 200, without packing headers', () => {
    expect(isCacheableAnswer(200)).toBe(true);
    for (const status of [201, 206, 304, 400, 401, 404, 500, 503]) expect(isCacheableAnswer(status)).toBe(false);
    expect(keptHeaders({ 'Content-Encoding': 'gzip', 'content-length': '10', 'content-type': 'application/json', 'content-range': '0-9/*' })).toEqual({
      'content-type': 'application/json',
      'content-range': '0-9/*',
    });
  });

  it('a change forgets everything, and an answer that was on its way during the change is not kept', () => {
    const store = new ShopReadStore<string>();
    const first = store.begin();
    expect(store.put('a', 'old', first)).toBe(true);
    expect(store.get('a')).toBe('old');
    const during = store.begin();
    store.clear();
    expect(store.get('a')).toBeUndefined();
    expect(store.put('b', 'stale', during)).toBe(false);
    expect(store.size).toBe(0);
    expect(store.put('b', 'fresh', store.begin())).toBe(true);
  });

  it('E2E_LIVE_SHOP_READS=1 switches it off; the counter line', () => {
    expect(cacheSwitchedOff({ E2E_LIVE_SHOP_READS: '1' })).toBe(true);
    expect(cacheSwitchedOff({})).toBe(false);
    expect(cacheSwitchedOff({ E2E_LIVE_SHOP_READS: '0' })).toBe(false);
    expect(shopReadsLine(3, 41)).toBe('Supabase shop reads: 3 from live, 41 from cache');
  });
});
