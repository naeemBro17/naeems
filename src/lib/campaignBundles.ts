import { supabase } from './supabase';
import { shopPrice } from './campaigns';

/**
 * Batch 80: campaign bundles (part 1). A bundle is a named, locked group of
 * a campaign's products sold together for one price below what they cost
 * one by one. This batch stores and shows them; buying them comes in
 * Batch 81. Until then every bundle has is_live = false, so only the admin
 * (live_campaign_bundles() checks is_admin()) gets them, as a preview.
 */

export interface BundleItem {
  product_id: string;
  /** null = the product's own size (or a product without sizes). */
  variant_id: string | null;
  quantity: number;
}

export interface CampaignBundle {
  id: string;
  campaign_id: string;
  name: string;
  bundle_price: number;
  is_live: boolean;
  items: BundleItem[];
}

export const BUNDLE_NAME_MAX = 60;

/** Turns the server's JSON into bundles (numbers may come as strings). */
export function parseBundles(raw: unknown): CampaignBundle[] {
  if (!Array.isArray(raw)) return [];
  const out: CampaignBundle[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== 'string' || typeof o.campaign_id !== 'string' || typeof o.name !== 'string') continue;
    const price = Number(o.bundle_price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const items: BundleItem[] = [];
    if (Array.isArray(o.items)) {
      for (const i of o.items) {
        if (typeof i !== 'object' || i === null) continue;
        const it = i as Record<string, unknown>;
        if (typeof it.product_id !== 'string') continue;
        items.push({
          product_id: it.product_id,
          variant_id: typeof it.variant_id === 'string' ? it.variant_id : null,
          quantity: Math.max(1, Math.round(Number(it.quantity) || 1)),
        });
      }
    }
    if (items.length < 2) continue;
    out.push({ id: o.id, campaign_id: o.campaign_id, name: o.name, bundle_price: price, is_live: o.is_live === true, items });
  }
  return out;
}

/** Bundles of the live campaigns; [] when the call fails (or migration-080
 *  is not run yet), so the campaign page never breaks because of it. */
export async function fetchLiveBundles(): Promise<CampaignBundle[]> {
  const { data, error } = await supabase.rpc('live_campaign_bundles');
  if (error) return [];
  return parseBundles(data);
}

/** Batch 81: the same, but null when the call fails (the check before an
 *  order is placed must not read "could not ask" as "no bundles"). */
export async function fetchLiveBundlesOrNull(): Promise<CampaignBundle[] | null> {
  const { data, error } = await supabase.rpc('live_campaign_bundles');
  if (error) return null;
  return parseBundles(data);
}

export async function fetchAdminBundles(campaignId: string): Promise<CampaignBundle[]> {
  const { data, error } = await supabase.rpc('admin_campaign_bundles', { p_campaign_id: campaignId });
  if (error) throw new Error(error.message);
  return parseBundles(data);
}

export async function saveAdminBundles(campaignId: string, bundles: readonly CampaignBundle[]): Promise<void> {
  // Batch 81: the id lets the database keep a saved bundle's id.
  const payload = bundles.map((b) => ({
    id: b.id,
    name: b.name.trim(),
    bundle_price: b.bundle_price,
    is_live: b.is_live,
    items: b.items.map((i) => ({ product_id: i.product_id, variant_id: i.variant_id, quantity: i.quantity })),
  }));
  const { error } = await supabase.rpc('admin_save_campaign_bundles', { p_campaign_id: campaignId, p_bundles: payload });
  if (error) throw new Error(error.message);
}

export interface BundleLinePrice {
  product_id: string;
  variant_id: string | null;
  quantity: number;
  retail: number;
  offer: number | null;
}

/** The price of one line bought on its own. */
export type LinePricer = (productId: string, variantId: string | null, retail: number, offer: number | null) => number;

/**
 * What the customer would pay for the same items bought one by one
 * (campaign prices). The shop uses the live campaign price (shopPrice); the
 * campaign editor passes its own pricer, because the campaign it is editing
 * may not be live yet and its prices may not be saved yet.
 */
export function bundleSeparateTotal(lines: readonly BundleLinePrice[], priceOf: LinePricer = shopPrice): number {
  return lines.reduce((sum, l) => sum + priceOf(l.product_id, l.variant_id, l.retail, l.offer) * l.quantity, 0);
}

export function bundleSaving(separateTotal: number, bundlePrice: number): number {
  return Math.max(0, Math.round(separateTotal - bundlePrice));
}

export type BundleProblem = 'name' | 'few-items' | 'price' | 'not-cheaper' | null;

/** First problem that stops a bundle from being saved, or null. */
export function bundleProblem(name: string, itemCount: number, bundlePrice: number, separateTotal: number): BundleProblem {
  if (name.trim().length === 0) return 'name';
  if (itemCount < 2) return 'few-items';
  if (!Number.isFinite(bundlePrice) || bundlePrice <= 0) return 'price';
  if (bundlePrice >= separateTotal) return 'not-cheaper';
  return null;
}
