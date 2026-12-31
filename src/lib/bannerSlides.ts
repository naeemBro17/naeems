import type { BannerSlide, BannerTarget, Brand, Category, ProductListItem } from '../types';
import { brandPath } from './brands';
import { campaignMaxPercent, type LiveCampaign } from './campaigns';
import { categoryPath } from './categoryFilter';
import { getDisplayPrice } from './pricing';
import { isOutOfStock } from './stockStatus';
import type { ProductVariant } from '../types';

/** The app_settings key the banners are stored under. */
export const BANNER_SLIDES_KEY = 'banner_slides';

/** Behind the words when no colour was picked (the shop's warm charcoal). */
export const DEFAULT_COLOUR = '#2A2724';
export const TITLE_MAX = 40;
export const LINE_MAX = 32;
/** The shape a banner has on a phone; the best shape for an own picture. */
export const PICTURE_SIZE = { width: 1320, height: 860 };
/** Most visitors never see a fourth one. */
export const GOOD_COUNT = 3;

const TARGETS: BannerTarget[] = ['shop', 'product', 'brand', 'category', 'campaign', 'contact', 'url'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;

export function emptyBannerSlide(): BannerSlide {
  return {
    id: crypto.randomUUID(),
    kind: 'made',
    title: '',
    line: '',
    target: 'product',
    target_id: '',
    image_url: null,
    side: 'right',
    colour: DEFAULT_COLOUR,
    show_arrow: true,
    show_words: false,
    starts_on: '',
    ends_on: '',
    is_active: true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Slides saved before Fix 174 said where they go in other words. */
function oldTarget(entry: Record<string, unknown>): { target: BannerTarget; target_id: string } {
  if (entry.cta_action === 'open_contact') return { target: 'contact', target_id: '' };
  if (entry.cta_action === 'open_url' && text(entry.cta_url).trim() !== '') return { target: 'url', target_id: text(entry.cta_url).trim() };
  return { target: 'shop', target_id: '' };
}

/**
 * Parses the stored JSON array. Every field is checked by itself, so an old
 * or partial row still gives a usable banner. A picture from before Fix 174
 * stays a picture, without words (they were never shown), with the arrow if
 * it had a button.
 */
export function parseBannerSlides(raw: string): BannerSlide[] {
  if (raw.trim() === '') return [];
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(decoded)) return [];

  return decoded.filter(isRecord).map((entry): BannerSlide => {
    const image_url = text(entry.image_url) === '' ? null : text(entry.image_url);
    const known = TARGETS.find((t) => t === entry.target);
    const where = known ? { target: known, target_id: text(entry.target_id) } : oldTarget(entry);
    return {
      id: text(entry.id) !== '' ? text(entry.id) : crypto.randomUUID(),
      kind: known ? (entry.kind === 'picture' ? 'picture' : 'made') : image_url ? 'picture' : 'made',
      title: text(entry.title),
      line: known ? text(entry.line) : text(entry.eyebrow_text),
      ...where,
      image_url,
      side: entry.side === 'left' ? 'left' : 'right',
      colour: COLOUR.test(text(entry.colour)) ? text(entry.colour) : DEFAULT_COLOUR,
      show_arrow: known ? entry.show_arrow !== false : text(entry.cta_button_text) !== '' || entry.cta_button_text === undefined,
      show_words: entry.show_words === true,
      starts_on: DAY.test(text(entry.starts_on)) ? text(entry.starts_on) : '',
      ends_on: DAY.test(text(entry.ends_on)) ? text(entry.ends_on) : '',
      is_active: entry.is_active !== false,
    };
  });
}

export function serializeBannerSlides(slides: BannerSlide[]): string {
  return JSON.stringify(slides);
}

/** Today in Bangladesh as "2026-12-31". */
export function dhakaToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2027-01-05" → "5 Jan". */
export function shortDay(day: string): string {
  return `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ''}`;
}

export interface BannerShop {
  products: readonly ProductListItem[];
  brands: readonly Brand[];
  categories: readonly Category[];
  /** Live ones for the shop; every one for the admin. */
  campaigns: readonly LiveCampaign[];
  variantsFor: (productId: string) => ProductVariant[];
}

export interface ResolvedBanner {
  href: string;
  /** Another website: a new tab. */
  external: boolean;
  /** The small line: Naeem's own, or the discount. */
  line: string;
}

/** Where it goes and its small line; null = the thing it is for is gone. */
export function resolveBanner(slide: BannerSlide, shop: BannerShop): ResolvedBanner | null {
  const own = slide.line.trim();
  const inside = (href: string, auto = ''): ResolvedBanner => ({ href, external: false, line: own !== '' ? own : auto });
  switch (slide.target) {
    case 'shop':
      return inside('/shop');
    case 'contact':
      return inside('/contact');
    case 'product': {
      const product = shop.products.find((p) => p.id === slide.target_id);
      if (!product || !product.is_active) return null;
      const save = getDisplayPrice(product).savePercent;
      return inside(`/product/${product.slug}`, save ? `Save ${save}%` : '');
    }
    case 'brand': {
      const brand = shop.brands.find((b) => b.id === slide.target_id);
      return brand ? inside(brandPath(brand)) : null;
    }
    case 'category': {
      const category = shop.categories.find((c) => c.id === slide.target_id);
      return category ? inside(categoryPath(category.slug)) : null;
    }
    case 'campaign': {
      const campaign = shop.campaigns.find((c) => c.id === slide.target_id);
      if (!campaign) return null;
      const max = campaignMaxPercent(campaign, shop.products, shop.variantsFor);
      return inside(`/campaign/${campaign.slug}`, max > 0 ? `Up to ${max}% off` : '');
    }
    case 'url': {
      const href = slide.target_id.trim();
      try {
        const url = new URL(href, window.location.origin);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
        if (href === '') return null;
        if (url.origin === window.location.origin) return inside(`${url.pathname}${url.search}${url.hash}`);
        return { href: url.href, external: true, line: own };
      } catch {
        return null;
      }
    }
  }
}

export type BannerState = 'live' | 'off' | 'soon' | 'ended' | 'gone' | 'sold_out';

/** Whether customers see it now, and if not, why. */
export function bannerState(slide: BannerSlide, shop: BannerShop, today: string = dhakaToday()): BannerState {
  if (!slide.is_active) return 'off';
  if (slide.ends_on !== '' && today > slide.ends_on) return 'ended';
  if (slide.starts_on !== '' && today < slide.starts_on) return 'soon';
  if (!resolveBanner(slide, shop)) return 'gone';
  if (slide.target === 'product') {
    const product = shop.products.find((p) => p.id === slide.target_id);
    if (product && isOutOfStock(product)) return 'sold_out';
  }
  return 'live';
}

/** The admin list's words for it. */
export function bannerStateText(slide: BannerSlide, state: BannerState): string {
  if (state === 'off') return 'Switched off';
  if (state === 'ended') return `Ended ${shortDay(slide.ends_on)}, hidden`;
  if (state === 'soon') return `Starts ${shortDay(slide.starts_on)}`;
  if (state === 'sold_out') return 'Sold out, hidden for now';
  if (state === 'gone') return slide.target === 'campaign' ? 'Campaign is not live, hidden' : 'Its page is gone, hidden';
  return slide.ends_on !== '' ? `Live until ${shortDay(slide.ends_on)}` : 'Live, no end date';
}
