import type { ProductListItem, ProductVariant, VariantFormData, VariantOption } from '../types';
import { isBuyable, optionStockFacts } from './buyRule';
import { saleDisplayPrice, type DisplayPrice } from './pricing';
import { displayCampaign, saleFor } from './campaigns';

/**
 * The ONLY sanctioned variant read source. Like products_view, the view
 * returns wholesale_price only to approved wholesalers/admins; the base
 * table's column is not readable by any API role.
 */
export const VARIANTS_VIEW = 'product_variants_view';

export const VARIANT_SELECT =
  'id, product_id, region, size, retail_price, offer_price, wholesale_price, has_wholesale, in_stock, stock_quantity, image_url, image_url_thumb, note, source_product_id, sort_order, created_at';

/** Batch 51: the same plus keep_selling / in_hand (migration-052). Until it
 *  is run those columns are missing and VARIANT_SELECT is used instead. */
export const VARIANT_SELECT_B51 = `${VARIANT_SELECT}, keep_selling, in_hand`;

/** Batch 62: plus is_visible ("Show in shop", migration-061). */
export const VARIANT_SELECT_B62 = `${VARIANT_SELECT_B51}, is_visible`;

/** Batch 62: the sizes the shop shows (a hidden one is for admin screens only). */
export function shopVisibleVariants(variants: ProductVariant[]): ProductVariant[] {
  return variants.some((v) => v.is_visible === false) ? variants.filter((v) => v.is_visible !== false) : variants;
}

/** A column the query asked for is not there yet (migration not run). */
export function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42703' || /column .* does not exist/i.test(error.message ?? ''));
}

/** Variants of one product in display order. */
export function sortVariants(variants: ProductVariant[]): ProductVariant[] {
  return [...variants].sort(
    (a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at)
  );
}

/**
 * Every distinct Region (or Size) already used anywhere in the catalog — a
 * product's own base label plus every real variant row, sorted alphabetically
 * — for the admin's guided Region/Size picker (see GuidedField in
 * SheetChrome.tsx). Picking from this list instead of retyping the value by
 * hand is what keeps a new variant's case/spacing consistent with existing
 * ones, so it can't silently look like a duplicate option.
 */
export function distinctRegions(products: ProductListItem[], variants: ProductVariant[]): string[] {
  const set = new Set<string>();
  for (const p of products) if (p.region) set.add(p.region);
  for (const v of variants) if (v.region) set.add(v.region);
  return Array.from(set).sort();
}

export function distinctSizes(products: ProductListItem[], variants: ProductVariant[]): string[] {
  const set = new Set<string>();
  for (const p of products) if (p.size) set.add(p.size);
  for (const v of variants) if (v.size) set.add(v.size);
  return Array.from(set).sort();
}

/** Distinct regions in the order they first appear. */
export function regionsOf(variants: ProductVariant[]): string[] {
  const seen = new Set<string>();
  const regions: string[] = [];
  for (const v of variants) {
    if (!seen.has(v.region)) {
      seen.add(v.region);
      regions.push(v.region);
    }
  }
  return regions;
}

/** Display pricing for one variant — same rules as getDisplayPrice()
 *  (Batch 66: a live campaign's sale price first). */
export function variantDisplayPrice(variant: ProductVariant): DisplayPrice {
  const sale = saleFor(variant.product_id, variant.id, variant.retail_price, variant.offer_price);
  if (sale) return saleDisplayPrice(sale.price, variant.retail_price, displayCampaign(sale.campaign));
  if (variant.offer_price !== null && variant.offer_price < variant.retail_price) {
    const savePercent = Math.round(
      ((variant.retail_price - variant.offer_price) / variant.retail_price) * 100
    );
    return { mainPrice: variant.offer_price, strikePrice: variant.retail_price, savePercent };
  }
  return { mainPrice: variant.retail_price, strikePrice: null, savePercent: null };
}

/**
 * The "from" price a card shows for a product with variants: the lowest
 * offer price across them, or the lowest retail price when no variant has
 * an offer. Null when there are no variants.
 */
export function lowestVariantPrice(variants: ProductVariant[]): number | null {
  if (variants.length === 0) return null;
  // Batch 66: when a size is in a live campaign, the lowest price anyone
  // pays (each size's own display price).
  if (variants.some((v) => saleFor(v.product_id, v.id, v.retail_price, v.offer_price) !== null)) {
    return Math.min(...variants.map((v) => variantDisplayPrice(v).mainPrice));
  }
  const offers = variants
    .map((v) => v.offer_price)
    .filter((p): p is number => p !== null);
  if (offers.length > 0) return Math.min(...offers);
  return Math.min(...variants.map((v) => v.retail_price));
}

export function emptyVariantForm(): VariantFormData {
  return {
    region: '',
    size: '',
    retail_price: '',
    offer_price: '',
    wholesale_price: '',
    in_stock: true,
    stock_quantity: '',
    image_url: null,
    note: '',
  };
}

export function variantToForm(variant: ProductVariant): VariantFormData {
  return {
    region: variant.region,
    size: variant.size,
    retail_price: String(variant.retail_price),
    offer_price: variant.offer_price !== null ? String(variant.offer_price) : '',
    wholesale_price:
      variant.wholesale_price !== null && variant.wholesale_price !== undefined
        ? String(variant.wholesale_price)
        : '',
    in_stock: variant.in_stock,
    stock_quantity:
      variant.stock_quantity !== null && variant.stock_quantity !== undefined
        ? String(variant.stock_quantity)
        : '',
    image_url: variant.image_url ?? null,
    note: variant.note ?? '',
  };
}

/** First problem with a variant form, or null when it can be saved. */
export function validateVariantForm(form: VariantFormData): string | null {
  if (form.region.trim() === '') return 'Region is required';
  if (form.size.trim() === '') return 'Size is required';
  const retail = Number(form.retail_price);
  if (form.retail_price.trim() === '' || Number.isNaN(retail) || retail < 0) {
    return 'Enter a retail price of 0 or more';
  }
  if (form.offer_price.trim() !== '') {
    const offer = Number(form.offer_price);
    if (Number.isNaN(offer) || offer < 0) return 'Enter a valid offer price';
    if (offer >= retail) return 'Offer price must be lower than the retail price';
  }
  if (form.wholesale_price.trim() !== '') {
    const wholesale = Number(form.wholesale_price);
    if (Number.isNaN(wholesale) || wholesale < 0) return 'Enter a valid wholesale price';
  }
  if (form.stock_quantity.trim() !== '') {
    const qty = Number(form.stock_quantity);
    if (!Number.isInteger(qty) || qty < 0) return 'Stock count must be a whole number';
  }
  return null;
}

/**
 * Whether a variant is available, same convention as Product's isInStock: a
 * tracked quantity (when set) always wins over the manual In Stock toggle,
 * and only an explicit 0 forces Out of Stock.
 */
export function isVariantInStock(variant: ProductVariant): boolean {
  // Batch 51: "Keep selling when out of stock" covers every option.
  return isBuyable(optionStockFacts(variant));
}

/** Leading number in a Size string ("340g" → 340, "50 ml" → 50) — Infinity
 *  for a size with no parseable number, so it always sorts last instead of
 *  breaking the order. */
function leadingSizeNumber(size: string): number {
  const match = size.match(/[\d.]+/);
  return match ? Number.parseFloat(match[0]) : Number.POSITIVE_INFINITY;
}

/** Every variant's own photo, smallest Size first — variants with no photo
 *  of their own contribute nothing here (see optionGalleryImages). */
export function variantImagesBySize(variants: ProductVariant[]): string[] {
  return [...variants]
    .filter((v): v is ProductVariant & { image_url: string } => v.image_url !== null)
    .sort((a, b) => leadingSizeNumber(a.size) - leadingSizeNumber(b.size))
    .map((v) => v.image_url);
}

/**
 * The detail page's gallery for the selected option — the one image rule the
 * whole site follows (Batch 23 Part 3):
 *
 * - The default option (the product's own data) shows the product's own
 *   photos first. Grid cards, bento tiles and search results show that same
 *   first photo (cardImage), so opening a product lands on exactly the image
 *   its card showed, and the hero morph lands on it too.
 * - Any other option shows its own photo first; with no photo of its own it
 *   falls back to the product's photos.
 * - Every other photo (the product's, other options') follows, each once, so
 *   nothing is ever missing from the gallery. Loading variants later only
 *   ever appends — it never changes which photo is first.
 */
export function optionGalleryImages(
  baseImages: string[],
  option: VariantOption,
  variants: ProductVariant[]
): string[] {
  const own = !option.isBase && option.image_url !== null ? [option.image_url] : baseImages;
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const url of [...own, ...baseImages, ...variantImagesBySize(variants)]) {
    if (!seen.has(url)) {
      ordered.push(url);
      seen.add(url);
    }
  }
  return ordered;
}

/** Display label for one option: "Region · Size", just one half if only one
 *  is set, or the fallback name when the base option has neither. */
export function variantOptionLabel(option: VariantOption, fallbackName: string): string {
  const parts = [option.region, option.size].filter((p) => p.trim() !== '');
  return parts.length > 0 ? parts.join(' · ') : fallbackName;
}

/**
 * The product's own data becomes selectable option zero. Never written back
 * as a database row — purely a read-time projection so the manual Add
 * Variant flow and the "combine products" flow don't have to duplicate the
 * product's price/stock/image/note into a real variant row just to make it
 * choosable alongside the others.
 */
function baseOption(product: ProductListItem): VariantOption {
  return {
    id: product.id,
    product_id: product.id,
    region: product.region ?? '',
    size: product.size ?? '',
    retail_price: product.retail_price,
    offer_price: product.offer_price,
    wholesale_price: product.wholesale_price,
    has_wholesale: product.has_wholesale,
    in_stock: product.stock_status !== 'out_of_stock',
    stock_quantity: product.stock_quantity,
    image_url: null,
    note: product.note,
    source_product_id: null,
    sort_order: -1,
    created_at: product.created_at,
    keep_selling: product.keep_selling,
    in_hand: product.in_hand,
    isBase: true,
  };
}

/**
 * Every selectable option for a product's detail page: the product's own
 * data first, then its real variant rows in display order. Length 1 (just
 * the base) means "nothing to select between" — callers should not show a
 * selector in that case; see CLAUDE.md / Naeems.txt "PART 5" for the full
 * three-state behaviour this backs.
 */
export function variantOptionsFor(product: ProductListItem, variants: ProductVariant[]): VariantOption[] {
  const base = baseOption(product);
  const rest: VariantOption[] = variants.map((v) => ({ ...v, isBase: false }));
  return [base, ...rest];
}
