import { cardImage, coverImage, isSmallCopy } from './productImages';
import { smartSearch } from './smartSearch';
import { variantOptionLabel, variantOptionsFor } from './variants';
import { shopPrice } from './campaigns';
import type { ProductListItem, ProductVariant } from '../types';

/**
 * Batch 45 Part 4: Admin → New order's product search. Each product shows
 * once. A product without options is one option (tap = add). A product with
 * options has its own size first (no option id — the product row, like the
 * shop's first option), then each option with its own price and stock.
 *
 * Batch 47: the sizes come from the shop's own product-page list
 * (variantOptionsFor), so the admin pickers (New order and Edit order) offer
 * exactly what a customer can pick, in the same order and with the same
 * names.
 */
export interface SellableOption {
  productId: string;
  variantId: string | null;
  key: string;
  label: string;
  productName: string;
  variantLabel: string | null;
  imageUrl: string | null;
  /** Batch 63: the small copy of the size's (else the product's) photo, or
   *  null when there is no small copy yet. Never the full-size photo. */
  thumbUrl: string | null;
  listPrice: number;
  /** Batch 63: the option's own retail price (struck through when the
   *  offer price is lower). */
  retailPrice: number;
  stockQuantity: number | null;
}

export interface SellableProduct {
  productId: string;
  name: string;
  options: SellableOption[];
  /** Batch 70: what the search reads: name, option labels, brand and SKU. */
  searchText: string;
}


/** Batch 63: a small copy only (thumb/ or card/ folder), else null. */
function smallOnly(full: string | null | undefined, small: string | null | undefined): string | null {
  return isSmallCopy(full, small) ? (small as string) : null;
}

export function productSearchGroups(products: readonly ProductListItem[], variantsFor: (productId: string) => ProductVariant[]): SellableProduct[] {
  const groups: SellableProduct[] = [];
  for (const p of products) {
    if (!p.is_active) continue;
    const all = variantOptionsFor(p, variantsFor(p.id));
    const hasChoice = all.length > 1;
    const productThumb = smallOnly(coverImage(p), p.image_urls_thumb?.[0]);
    const options = all.map((o): SellableOption => {
      // A product with no options is just its name (no size label).
      const label = hasChoice ? variantOptionLabel(o, '') : '';
      return {
        productId: p.id,
        variantId: o.isBase ? null : o.id,
        key: o.isBase ? p.id : `${p.id}::${o.id}`,
        label: label ? `${p.name} — ${label}` : p.name,
        productName: p.name,
        variantLabel: label || null,
        imageUrl: o.image_url ?? cardImage(p),
        thumbUrl: o.image_url ? (smallOnly(o.image_url, o.image_url_thumb) ?? productThumb) : productThumb,
        // Batch 66: a product in a live campaign is offered at its sale price.
        listPrice: shopPrice(p.id, o.isBase ? null : o.id, o.retail_price, o.offer_price),
        retailPrice: o.retail_price,
        stockQuantity: o.stock_quantity,
      };
    });
    const searchText = [p.name, ...options.map((o) => o.variantLabel ?? ''), p.brand ?? '', p.sku ?? ''].join(' ');
    groups.push({ productId: p.id, name: p.name, options, searchText });
  }
  return groups;
}

/** Products matching the search (Batch 70: every word starts a word of the
 *  name, an option label, the brand or the SKU, in any order, like Kaarbar;
 *  a typo falls back to close spellings). */
export function searchProductGroups(groups: readonly SellableProduct[], query: string, limit = 20): SellableProduct[] {
  if (query.trim() === '') return [];
  return smartSearch(groups, query, (p) => p.searchText).slice(0, limit);
}
