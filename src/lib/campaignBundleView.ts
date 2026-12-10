import type { ProductListItem, ProductVariant } from '../types';
import { optionStockFacts, productStockFacts, unitsSellable } from './buyRule';
import { cardImage } from './productImages';
import { bundleSeparateTotal, type BundleLinePrice, type CampaignBundle } from './campaignBundles';

/** One product of a bundle card: its name (with the chosen size) and photo. */
export interface BundleViewLine {
  key: string;
  name: string;
  imageUrl: string | null;
  /** Batch 81: for the cart (the name without the size, and the size). */
  productId: string;
  variantId: string | null;
  productName: string;
  label: string | null;
}

/** What the campaign page shows for one bundle (Batch 80). */
export interface BundleView {
  bundle: CampaignBundle;
  lines: BundleViewLine[];
  /** The same items bought one by one at today's (campaign) prices. */
  separateTotal: number;
  /** Every product (and chosen size) has stock for its quantity. */
  inStock: boolean;
}

function withSize(name: string, size: string | null | undefined): string {
  const s = size?.trim() ?? '';
  return s === '' ? name : `${name} (${s})`;
}

/**
 * A bundle as the campaign page shows it, or null when one of its products
 * (or chosen sizes) is not in the shop any more: a bundle is locked, so it
 * is not shown with a product missing. Stock follows the shop's one buy
 * rule (buyRule.ts), the same the product card's "In Stock" dot uses.
 */
export function bundleView(
  bundle: CampaignBundle,
  products: readonly ProductListItem[],
  variantsFor: (productId: string) => ProductVariant[]
): BundleView | null {
  const lines: BundleViewLine[] = [];
  const prices: BundleLinePrice[] = [];
  let inStock = true;
  for (const item of bundle.items) {
    const product = products.find((p) => p.id === item.product_id && p.is_active);
    if (!product) return null;
    const variants = variantsFor(product.id);
    const key = `${item.product_id}::${item.variant_id ?? ''}`;
    if (item.variant_id === null) {
      const label = variants.length > 0 ? product.size?.trim() || null : null;
      lines.push({
        key,
        name: withSize(product.name, label),
        imageUrl: cardImage(product),
        productId: product.id,
        variantId: null,
        productName: product.name,
        label,
      });
      prices.push({ ...item, retail: product.retail_price, offer: product.offer_price });
      if (unitsSellable(productStockFacts(product)) < item.quantity) inStock = false;
    } else {
      const variant = variants.find((v) => v.id === item.variant_id);
      if (!variant) return null;
      lines.push({
        key,
        name: withSize(product.name, variant.size),
        imageUrl: variant.image_url_thumb ?? cardImage(product),
        productId: product.id,
        variantId: variant.id,
        productName: product.name,
        label: variant.size?.trim() || null,
      });
      prices.push({ ...item, retail: variant.retail_price, offer: variant.offer_price });
      if (unitsSellable(optionStockFacts(variant, product.keep_selling)) < item.quantity) inStock = false;
    }
  }
  return { bundle, lines, separateTotal: bundleSeparateTotal(prices), inStock };
}
