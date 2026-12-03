import { supabase } from './supabase';
import { PRODUCTS_VIEW, PRODUCT_SELECT } from '../contexts/ProductContext';
import { cleanLongText } from './richText';
import type { Product, ProductListItem, ProductLongTextField } from '../types';

/**
 * Fix 73.1: the shared product list (useProducts) leaves out the three long
 * text columns to save Supabase bandwidth on every page open. The screens
 * that show or save them load them here, for the products they need.
 */

export const LONG_TEXT_FIELDS = ['description', 'how_to_use', 'key_ingredients'] as const satisfies readonly ProductLongTextField[];

export type ProductTexts = Pick<Product, ProductLongTextField>;

const TEXT_SELECT = `id, ${LONG_TEXT_FIELDS.join(', ')}`;

/** Ids per request (keeps the address short). */
const IDS_PER_REQUEST = 100;

/** True when the row really holds the long text (a full row, not a list row). */
export function hasLongTexts(product: ProductListItem | Product): product is Product {
  return LONG_TEXT_FIELDS.every((field) => field in product);
}

export function textsOf(product: Product): ProductTexts {
  return { description: product.description, how_to_use: product.how_to_use, key_ingredients: product.key_ingredients };
}

/** A list row made full with its long text. */
export function withTexts(product: ProductListItem, texts: ProductTexts): Product {
  return { ...product, ...texts };
}

/**
 * The long text of these products, by id. null when the read failed (the
 * caller must then not show or save the text). A product that no longer
 * exists is simply missing from the map.
 */
export async function fetchProductTexts(ids: readonly string[]): Promise<Map<string, ProductTexts> | null> {
  const out = new Map<string, ProductTexts>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += IDS_PER_REQUEST) {
    const chunk = unique.slice(i, i + IDS_PER_REQUEST);
    const { data, error } = await supabase.from(PRODUCTS_VIEW).select(TEXT_SELECT).in('id', chunk);
    if (error) return null;
    for (const row of (data ?? []) as unknown as (ProductTexts & { id: string })[]) {
      out.set(row.id, { description: row.description, how_to_use: row.how_to_use, key_ingredients: row.key_ingredients });
    }
  }
  return out;
}

/** One product's full row. `failed` = the read itself failed (offline). */
export async function fetchFullProduct(id: string): Promise<{ product: Product | null; failed: boolean }> {
  const { data, error } = await supabase.from(PRODUCTS_VIEW).select(PRODUCT_SELECT).eq('id', id).maybeSingle();
  if (error) return { product: null, failed: true };
  return { product: (data as Product | null) ?? null, failed: false };
}

/** Texts read this visit, by product id and last change (a saved edit
 *  changes updated_at, so an old copy is never shown after it). */
const textCache = new Map<string, ProductTexts>();
const pending = new Map<string, Promise<ProductTexts | null>>();

function cacheKey(product: ProductListItem): string {
  return `${product.id}:${product.updated_at}`;
}

/** The texts already at hand for this product (full row or read before). */
export function knownTexts(product: ProductListItem | Product): ProductTexts | null {
  if (hasLongTexts(product)) return textsOf(product);
  return textCache.get(cacheKey(product)) ?? null;
}

/** The product's long text, read once per visit. null when it failed. */
export function loadProductTexts(product: ProductListItem | Product): Promise<ProductTexts | null> {
  const known = knownTexts(product);
  if (known) return Promise.resolve(known);
  const key = cacheKey(product);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const request = fetchProductTexts([product.id])
    .then((map) => {
      const texts = map?.get(product.id) ?? null;
      if (texts) textCache.set(key, texts);
      return texts;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

/**
 * What Save writes for the three long texts. Editing a product: only the
 * texts the loaded row really held — a row from the slim list (no long
 * text) never writes them, so a description can never be blanked because
 * it was not loaded. A new product (no row): all three.
 */
export function longTextPatch(
  product: ProductListItem | Product | null,
  form: Record<ProductLongTextField, string>
): Partial<ProductTexts> {
  const patch: Partial<ProductTexts> = {};
  for (const field of LONG_TEXT_FIELDS) {
    if (product !== null && !(field in product)) continue;
    patch[field] = cleanLongText(form[field]);
  }
  return patch;
}
