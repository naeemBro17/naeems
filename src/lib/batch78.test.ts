import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  endsInText,
  liveCampaignsNow,
  parseCampaigns,
  setLiveCampaigns,
  sortCampaignProducts,
  type LiveCampaign,
} from './campaigns';
import {
  awayText,
  deliveryFeeAfterRule,
  freeDeliveryProgress,
  freeDeliveryRule,
  overText,
  qualifiesForFreeDelivery,
  takaTight,
} from './freeDelivery';
import { addBlockOnTop, campaignLink, parseFreeFrom } from './campaignsAdmin';
import { computePromoDiscount } from './promoCodes';
import { showsFreeDeliveryBar } from '../components/campaign/FreeDelivery';
import { campaignPreview, isCampaignSlug, renderPreviewHtml, SHOP_DESCRIPTION, SHOP_IMAGE, WINTER_IMAGE } from '../../api/_og';

const HOUR = 3600_000;
const INSIDE = 70;
const OUTSIDE = 130;

function campaign(over: Partial<LiveCampaign> = {}): LiveCampaign {
  const now = Date.now();
  return {
    id: 'wf',
    name: 'Winter Fest',
    slug: 'winter-fest',
    style: 'winter',
    discount_mode: 'own_price',
    percent: null,
    starts_at: new Date(now - HOUR).toISOString(),
    ends_at: new Date(now + 48 * HOUR).toISOString(),
    items: [],
    button_label: '12.12',
    free_delivery_from: 2500,
    ...over,
  };
}

afterEach(() => setLiveCampaigns([]));

describe('Batch 78 free delivery rule (same as SQL campaign_free_delivery_from)', () => {
  const rule = freeDeliveryRule([campaign()]);

  it('below the amount: normal delivery inside and outside Dhaka', () => {
    expect(qualifiesForFreeDelivery(2499, rule)).toBe(false);
    expect(deliveryFeeAfterRule(INSIDE, 2499, rule)).toBe(INSIDE);
    expect(deliveryFeeAfterRule(OUTSIDE, 2499.99, rule)).toBe(OUTSIDE);
  });

  it('exactly the amount: free, inside and outside Dhaka', () => {
    expect(deliveryFeeAfterRule(INSIDE, 2500, rule)).toBe(0);
    expect(deliveryFeeAfterRule(OUTSIDE, 2500, rule)).toBe(0);
    // Float sums never tip it either way.
    expect(qualifiesForFreeDelivery(0.1 + 0.2 + 2499.7, rule)).toBe(true);
  });

  it('above the amount: free', () => {
    expect(deliveryFeeAfterRule(INSIDE, 3200, rule)).toBe(0);
    expect(deliveryFeeAfterRule(OUTSIDE, 9999, rule)).toBe(0);
  });

  it('campaign not live (not started, or over): no rule, normal delivery', () => {
    const now = Date.now();
    setLiveCampaigns([
      campaign({ id: 'later', starts_at: new Date(now + HOUR).toISOString(), ends_at: new Date(now + 9 * HOUR).toISOString() }),
      campaign({ id: 'over', starts_at: new Date(now - 9 * HOUR).toISOString(), ends_at: new Date(now - 1000).toISOString() }),
    ]);
    const live = freeDeliveryRule(liveCampaignsNow());
    expect(live).toBeNull();
    expect(deliveryFeeAfterRule(INSIDE, 5000, live)).toBe(INSIDE);
    expect(deliveryFeeAfterRule(OUTSIDE, 5000, live)).toBe(OUTSIDE);
  });

  it('a live campaign is picked up from the store', () => {
    setLiveCampaigns([campaign()]);
    expect(freeDeliveryRule(liveCampaignsNow())).toEqual({ campaignId: 'wf', campaignName: 'Winter Fest', from: 2500 });
  });

  it('amount empty: no free delivery', () => {
    const none = freeDeliveryRule([campaign({ free_delivery_from: null })]);
    expect(none).toBeNull();
    expect(deliveryFeeAfterRule(INSIDE, 100000, none)).toBe(INSIDE);
  });

  it('several live campaigns: the lowest amount wins', () => {
    const r = freeDeliveryRule([campaign({ id: 'a', free_delivery_from: 3000 }), campaign({ id: 'b', name: 'Eid', free_delivery_from: 2000 })]);
    expect(r).toEqual({ campaignId: 'b', campaignName: 'Eid', from: 2000 });
  });

  it('with a promo code the amount is checked BEFORE the code', () => {
    const subtotal = 2500;
    const discount = computePromoDiscount({ code: 'SAVE100', discountType: 'fixed', discountAmount: 100 }, subtotal);
    expect(discount).toBe(100);
    // 2500 - 100 = 2400 is below 2500, but the rule reads 2500.
    expect(deliveryFeeAfterRule(INSIDE, subtotal, rule)).toBe(0);
    expect(Math.max(0, subtotal + deliveryFeeAfterRule(INSIDE, subtotal, rule) - discount)).toBe(2400);
  });

  it('the progress bar: how much is left and how full', () => {
    if (!rule) throw new Error('no rule');
    expect(freeDeliveryProgress(1000, rule)).toEqual({ unlocked: false, left: 1500, ratio: 0.4 });
    expect(freeDeliveryProgress(2500, rule)).toEqual({ unlocked: true, left: 0, ratio: 1 });
    expect(freeDeliveryProgress(0, rule).ratio).toBe(0);
    expect(freeDeliveryProgress(1250.5, rule).left).toBe(1249.5);
  });

  it('the approved words', () => {
    expect(awayText(1500)).toBe('You are ৳1,500 away from free delivery');
    expect(overText(2500)).toBe('Free delivery on orders over ৳2,500');
    expect(takaTight(1249.5)).toBe('৳1,249.50');
  });
});

describe('Batch 78 campaign data', () => {
  it('reads the button label and free delivery; missing (SQL not run) means none', () => {
    const base = { id: 'x', slug: 'x', name: 'X', items: [] };
    const [withFields] = parseCampaigns([{ ...base, button_label: ' 12.12 ', free_delivery_from: '2500.00' }]);
    expect(withFields.button_label).toBe('12.12');
    expect(withFields.free_delivery_from).toBe(2500);
    const [old] = parseCampaigns([base]);
    expect(old.button_label).toBeNull();
    expect(old.free_delivery_from).toBeNull();
    const [bad] = parseCampaigns([{ ...base, button_label: '', free_delivery_from: 0 }]);
    expect(bad.button_label).toBeNull();
    expect(bad.free_delivery_from).toBeNull();
  });

  it('campaign page sort: Featured keeps Naeem\'s order, Biggest discount, A to Z', () => {
    const list = [
      { id: '1', name: 'cerave cream' },
      { id: '2', name: 'Avene water' },
      { id: '3', name: 'Bioderma gel' },
    ];
    const pct: Record<string, number> = { '1': 20, '2': 35, '3': 20 };
    expect(sortCampaignProducts(list, 'featured', (p) => pct[p.id]).map((p) => p.id)).toEqual(['1', '2', '3']);
    expect(sortCampaignProducts(list, 'discount', (p) => pct[p.id]).map((p) => p.id)).toEqual(['2', '1', '3']);
    expect(sortCampaignProducts(list, 'az', (p) => pct[p.id]).map((p) => p.id)).toEqual(['2', '3', '1']);
  });

  it('"Ends in 12d 04h 10m"', () => {
    expect(endsInText({ d: 12, h: 4, m: 10 })).toBe('Ends in 12d 04h 10m');
    expect(endsInText({ d: 0, h: 0, m: 5 })).toBe('Ends in 0d 00h 05m');
  });
});

describe('Batch 78 admin editor', () => {
  it('a new product goes to the top (Featured follows the list)', () => {
    const blocks = [{ productId: 'a' }, { productId: 'b' }];
    expect(addBlockOnTop(blocks, { productId: 'c' }).map((b) => b.productId)).toEqual(['c', 'a', 'b']);
    expect(addBlockOnTop(blocks, { productId: 'b' }).map((b) => b.productId)).toEqual(['b', 'a']);
  });

  it('free delivery field: empty, an amount, or refused', () => {
    expect(parseFreeFrom('')).toBeNull();
    expect(parseFreeFrom(' 2500 ')).toBe(2500);
    expect(parseFreeFrom('0')).toBe('bad');
    expect(parseFreeFrom('-5')).toBe('bad');
    expect(parseFreeFrom('abc')).toBe('bad');
  });

  it('the shareable link', () => {
    expect(campaignLink('winter-fest', 'https://naeems-all.vercel.app')).toBe('https://naeems-all.vercel.app/campaign/winter-fest');
  });
});

describe('Batch 78 floating bar and link preview', () => {
  it('the floating bar stays off the cart, checkout and admin', () => {
    for (const p of ['/', '/shop', '/search', '/product/x', '/campaign/winter-fest', '/brand/avene', '/wishlist']) {
      expect(showsFreeDeliveryBar(p)).toBe(true);
    }
    for (const p of ['/cart', '/checkout/delivery', '/checkout/summary', '/admin', '/admin/orders/new', '/admin-access']) {
      expect(showsFreeDeliveryBar(p)).toBe(false);
    }
  });

  it('Fix 91: off the signed-out Account page (intro and sign-in); kept on the signed-in Account page', () => {
    expect(showsFreeDeliveryBar('/account', true)).toBe(false);
    expect(showsFreeDeliveryBar('/account/', true)).toBe(false);
    expect(showsFreeDeliveryBar('/account', false)).toBe(true);
    expect(showsFreeDeliveryBar('/', true)).toBe(true);
    expect(showsFreeDeliveryBar('/product/x', true)).toBe(true);
  });

  it('campaign preview: name, "Up to X% off", the winter picture; no price', () => {
    const f = campaignPreview('Winter Fest', 40, 'winter', 'https://naeems-all.vercel.app/campaign/winter-fest');
    expect(f.title).toBe("Winter Fest | NAEEM'S");
    expect(f.description).toMatch(/^Up to 40% off\./);
    expect(f.image).toBe(WINTER_IMAGE);
    const html = renderPreviewHtml(f);
    expect(html).not.toMatch(/৳/);
    const plain = campaignPreview('Eid Sale', 0, 'plain', 'https://naeems-all.vercel.app/campaign/eid-sale');
    expect(plain.description).toBe(SHOP_DESCRIPTION);
    expect(plain.image).toBe(SHOP_IMAGE);
    expect(isCampaignSlug('winter-fest')).toBe(true);
    expect(isCampaignSlug('Winter Fest')).toBe(false);
  });

  it('vercel.json sends only link-preview robots to the campaign preview', () => {
    const config = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      rewrites: { source: string; destination: string; has?: { value: string }[] }[];
    };
    const rule = config.rewrites.find((r) => r.source === '/campaign/:slug');
    expect(rule?.destination).toBe('/api/campaign-og?slug=:slug');
    expect(rule?.has?.[0].value).toContain('facebookexternalhit');
    expect(config.rewrites[config.rewrites.length - 1].source).toBe('/(.*)');
  });
});
