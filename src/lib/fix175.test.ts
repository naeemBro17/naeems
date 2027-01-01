import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ supabase: { rpc: () => Promise.resolve({ data: null, error: null }) } }));

import { packCart, unpackCart } from './cartCarry';
import { firstOrderApplies, isFirstOrderCode, parseFirstOrderOffer } from './firstOrder';
import { androidAnyBrowserIntentUrl, carryUrl } from './inAppBrowser';
import { APP_ASK_AGAIN_MS, appAskDue, readArrival } from './push';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';

describe('Fix 175: the cart in the link', () => {
  it('comes back the same, also with ৳ and Bangla in the option name', () => {
    const packed = packCart([
      { productId: A, variantId: null, variantLabel: null, quantity: 2 },
      { productId: B, variantId: A, variantLabel: 'AU · ৩৪০ গ্রাম', quantity: 1 },
    ]);
    expect(packed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(unpackCart(packed)).toEqual([
      { productId: A, variantId: null, label: null, quantity: 2 },
      { productId: B, variantId: A, label: 'AU · ৩৪০ গ্রাম', quantity: 1 },
    ]);
    expect(packCart([])).toBeNull();
  });
  it('throws nonsense away', () => {
    const pack = (rows: unknown) => btoa(JSON.stringify(rows));
    expect(unpackCart('%%%')).toEqual([]);
    expect(unpackCart(pack([['x', '', 1, '']]))).toEqual([]);
    expect(unpackCart(pack([[A, '', -1, '']]))).toEqual([]);
    expect(unpackCart(pack([[A, '', 1.5, '']]))).toEqual([]);
    expect(unpackCart(pack([[A, '', 900, '']]))[0].quantity).toBe(30);
    expect(unpackCart(pack({ a: 1 }))).toEqual([]);
  });
});

describe('Fix 175: leaving Messenger', () => {
  it('the link carries the cart and the order, and keeps what was in it', () => {
    const url = new URL(carryUrl({ path: '/product/bio-oil?ref=fb', cart: 'abc', follow: 'f'.repeat(64) }));
    expect(url.pathname).toBe('/product/bio-oil');
    expect(url.searchParams.get('ref')).toBe('fb');
    expect(url.searchParams.get('cart')).toBe('abc');
    expect(url.searchParams.get('follow')).toHaveLength(64);
    expect(new URL(carryUrl({ path: '/cart', cart: null, follow: null })).search).toBe('');
  });
  it("a phone without Chrome gets its own browser: no app is named", () => {
    const intent = androidAnyBrowserIntentUrl('https://shop.test/cart?cart=abc');
    expect(intent).toMatch(/^intent:\/\/shop\.test\/cart\?cart=abc#Intent;scheme=https;/);
    expect(intent).not.toContain('package=');
  });
  it('arriving: the private parts leave the address', () => {
    const link = readArrival('/cart', `?cart=abc&follow=${'a'.repeat(64)}&x=1`);
    expect(link).toEqual({ clean: '/cart?x=1', tapped: null, follow: 'a'.repeat(64), cart: 'abc' });
  });
});

describe('Fix 175: the first-order coupon', () => {
  it('reads the offer, or nothing', () => {
    expect(parseFirstOrderOffer({ amount: '50.00', min: 1500, days: 7 })).toEqual({ amount: 50, min: 1500, days: 7 });
    expect(parseFirstOrderOffer(null)).toBeNull();
    expect(parseFirstOrderOffer({ amount: 0, min: 1500, days: 7 })).toBeNull();
  });
  it('only from the smallest order, and only with something not on sale', () => {
    const c = { amount: 50, min: 1500 };
    expect(firstOrderApplies(c, 1500, 1500)).toBe(true);
    expect(firstOrderApplies(c, 1499, 1499)).toBe(false);
    expect(firstOrderApplies(c, 2000, 0)).toBe(false);
    expect(firstOrderApplies(null, 5000, 5000)).toBe(false);
    expect(isFirstOrderCode('first-order')).toBe(true);
    expect(isFirstOrderCode('EID10')).toBe(false);
  });
});

describe('Fix 175: the installed app asks', () => {
  const now = 1_800_000_000_000;
  it('twice at most, a week apart', () => {
    expect(appAskDue('off', false, null, now)).toBe(true);
    expect(appAskDue('off', false, `1:${now - APP_ASK_AGAIN_MS + 1}`, now)).toBe(false);
    expect(appAskDue('off', false, `1:${now - APP_ASK_AGAIN_MS}`, now)).toBe(true);
    expect(appAskDue('off', false, '2:0', now)).toBe(false);
  });
  it('once to somebody who only gets parcel news; never when all is on, blocked or impossible', () => {
    expect(appAskDue('on', false, null, now)).toBe(true);
    expect(appAskDue('on', false, '1:0', now)).toBe(false);
    expect(appAskDue('on', true, null, now)).toBe(false);
    expect(appAskDue('blocked', false, null, now)).toBe(false);
    expect(appAskDue('unsupported', false, null, now)).toBe(false);
    expect(appAskDue('unknown', false, null, now)).toBe(false);
  });
});
