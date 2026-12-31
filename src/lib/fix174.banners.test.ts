import { describe, expect, it } from 'vitest';
import { coloursFromPixels, whiteContrast } from './bannerColours';
import {
  DEFAULT_COLOUR,
  bannerState,
  bannerStateText,
  dhakaToday,
  emptyBannerSlide,
  parseBannerSlides,
  resolveBanner,
  serializeBannerSlides,
  shortDay,
  type BannerShop,
} from './bannerSlides';
import type { BannerSlide, Brand, Category, ProductListItem } from '../types';

const product = { id: 'p1', slug: 'bio-oil', name: 'Bio Oil', is_active: true, retail_price: 1000, offer_price: 880, stock_status: 'in_stock', stock_quantity: 5, keep_selling: false } as unknown as ProductListItem;
const shop = (over: Partial<BannerShop> = {}): BannerShop => ({
  products: [product],
  brands: [{ id: 'b1', slug: 'lenor' } as unknown as Brand],
  categories: [{ id: 'c1', slug: 'face-care' } as unknown as Category],
  campaigns: [],
  variantsFor: () => [],
  ...over,
});
const slide = (over: Partial<BannerSlide>): BannerSlide => ({ ...emptyBannerSlide(), target_id: 'p1', title: 'x', ...over });

describe('Fix 174: banners saved before it', () => {
  it('a picture stays a picture, keeps its link, and its hidden title stays hidden', () => {
    const [old] = parseBannerSlides(
      JSON.stringify([{ id: 'slide-1', title: 'Old', eyebrow_text: 'e', cta_button_text: 'Shop Now', cta_action: 'open_url', cta_url: 'https://a.test/x', image_url: 'https://i.test/1.webp', is_active: true }])
    );
    expect(old).toMatchObject({ id: 'slide-1', kind: 'picture', target: 'url', target_id: 'https://a.test/x', show_arrow: true, show_words: false, starts_on: '', ends_on: '' });
    expect(parseBannerSlides(JSON.stringify([{ cta_action: 'open_contact', title: 'T' }]))[0]).toMatchObject({ kind: 'made', target: 'contact' });
    expect(parseBannerSlides(JSON.stringify([{ cta_button_text: '', image_url: 'x' }]))[0]).toMatchObject({ target: 'shop', show_arrow: false });
  });

  it('what is saved reads back the same; rubbish is no banner', () => {
    const made = slide({ side: 'left', colour: '#9c3d0c', ends_on: '2027-01-05' });
    expect(parseBannerSlides(serializeBannerSlides([made]))).toEqual([made]);
    expect(parseBannerSlides('{oops')).toEqual([]);
    expect(parseBannerSlides(JSON.stringify([{ target: 'shop', colour: 'red;x', ends_on: 'soon' }]))[0]).toMatchObject({ colour: DEFAULT_COLOUR, ends_on: '' });
  });
});

describe('Fix 174: when a banner shows', () => {
  const day = '2026-12-31';
  it('its dates count both days, in Bangladesh', () => {
    expect(bannerState(slide({ ends_on: '2026-12-24' }), shop(), day)).toBe('ended');
    expect(bannerState(slide({ ends_on: day, starts_on: day }), shop(), day)).toBe('live');
    expect(bannerState(slide({ starts_on: '2027-01-05' }), shop(), day)).toBe('soon');
    expect(dhakaToday(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01');
    expect(bannerStateText(slide({ ends_on: '2026-12-24' }), 'ended')).toBe('Ended 24 Dec, hidden');
    expect(shortDay('2027-01-05')).toBe('5 Jan');
  });

  it('is hidden when switched off, sold out, or its page is gone', () => {
    expect(bannerState(slide({ is_active: false }), shop(), day)).toBe('off');
    expect(bannerState(slide({}), shop({ products: [{ ...product, stock_quantity: 0, stock_status: 'out_of_stock' }] }), day)).toBe('sold_out');
    expect(bannerState(slide({ target_id: 'nope' }), shop(), day)).toBe('gone');
    expect(bannerState(slide({ target: 'campaign', target_id: 'k' }), shop(), day)).toBe('gone');
  });

  it('knows its page and writes the discount by itself, unless Naeem wrote a line', () => {
    expect(resolveBanner(slide({}), shop())).toEqual({ href: '/product/bio-oil', external: false, line: 'Save 12%' });
    expect(resolveBanner(slide({ line: 'New in' }), shop())?.line).toBe('New in');
    expect(resolveBanner(slide({ target: 'brand', target_id: 'b1' }), shop())?.href).toBe('/brand/lenor');
    expect(resolveBanner(slide({ target: 'url', target_id: 'https://a.test/x' }), shop())).toMatchObject({ external: true });
    expect(resolveBanner(slide({ target: 'url', target_id: `${window.location.origin}/brands` }), shop())).toMatchObject({ href: '/brands', external: false });
    expect(resolveBanner(slide({ target: 'url', target_id: 'javascript:alert(1)' }), shop())).toBeNull();
    expect(resolveBanner(slide({ target: 'url', target_id: '' }), shop())).toBeNull();
  });
});

describe("Fix 174: colours from the banner's photo", () => {
  const paint = (at: (x: number) => [number, number, number]) => {
    const px: number[] = [];
    for (let y = 0; y < 12; y += 1) for (let x = 0; x < 12; x += 1) px.push(...at(x), 255);
    return px;
  };
  it('takes the side that meets the words first; white letters can always be read', () => {
    const px = paint((x) => (x < 5 ? [237, 146, 75] : [40, 90, 220]));
    const left = coloursFromPixels(px, 12, 12, 'left');
    const [r, , b] = [1, 3, 5].map((i) => parseInt(left[0].slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(b);
    expect(left).toHaveLength(3);
    for (const c of left) expect(whiteContrast(c)).toBeGreaterThanOrEqual(5.5);
  });
  it('a white photo gives the calm default', () => {
    expect(coloursFromPixels(paint(() => [250, 250, 249]), 12, 12, 'left')).toEqual([DEFAULT_COLOUR]);
  });
});
