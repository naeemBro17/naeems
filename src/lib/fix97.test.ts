import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllPlaces, PLACE_MAX_AGE_MS, prunePlaces, readPlace, writePlace } from './placeMemory';
import { decideResume, isNeverResume, readSavedLocation, saveLocation, type ResumeInput } from './resumeLocation';

const LOT = '/admin?tab=inventory&inv=lot&lot=11111111-2222-4333-8444-555555555555';

function input(over: Partial<ResumeInput>): ResumeInput {
  return {
    pathname: '/admin',
    search: '',
    hash: '',
    saved: LOT,
    navType: 'navigate',
    standalone: false,
    alreadyDecided: false,
    ...over,
  };
}

describe('Fix 97: decideResume', () => {
  it('admin start with a saved admin place goes to it', () => {
    expect(decideResume(input({}))).toBe(LOT);
    expect(decideResume(input({ navType: 'reload' }))).toBe(LOT);
  });

  it('admin start with no saved place (missing or expired) stays', () => {
    expect(decideResume(input({ saved: null }))).toBeNull();
  });

  it('admin start with a saved shop place stays on the admin start', () => {
    expect(decideResume(input({ saved: '/product/vitamin-c-serum' }))).toBeNull();
  });

  it('shop start in a normal browser visit is never moved', () => {
    expect(decideResume(input({ pathname: '/', saved: '/product/vitamin-c-serum' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', saved: '/product/vitamin-c-serum', navType: 'unknown' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', saved: '/product/vitamin-c-serum', navType: 'prerender' }))).toBeNull();
  });

  it('shop start after a reload, a browser restore or in the installed app goes back', () => {
    const shop = { pathname: '/', saved: '/product/vitamin-c-serum' };
    expect(decideResume(input({ ...shop, navType: 'reload' }))).toBe('/product/vitamin-c-serum');
    expect(decideResume(input({ ...shop, navType: 'back_forward' }))).toBe('/product/vitamin-c-serum');
    expect(decideResume(input({ ...shop, standalone: true }))).toBe('/product/vitamin-c-serum');
  });

  it('a never-resume saved place is never opened', () => {
    for (const saved of ['/balance/abc123secret', '/checkout/success', '/admin-access', '/account', '/shop?code=xyz']) {
      expect(decideResume(input({ pathname: '/', saved, standalone: true })), saved).toBeNull();
    }
  });

  it('a saved place equal to here does nothing', () => {
    expect(decideResume(input({ search: '?tab=inventory&inv=lot&lot=11111111-2222-4333-8444-555555555555' }))).toBeNull();
  });

  it('any other address (a shared link) is never moved', () => {
    expect(decideResume(input({ pathname: '/product/other', navType: 'reload', standalone: true }))).toBeNull();
    expect(decideResume(input({ pathname: '/admin', search: '?tab=orders' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', search: '?utm_source=facebook', navType: 'reload' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', hash: '#top', standalone: true, saved: '/shop' }))).toBeNull();
  });

  it('decides only once', () => {
    expect(decideResume(input({ alreadyDecided: true }))).toBeNull();
  });
});

describe('Fix 97: never-resume addresses', () => {
  it('matches the sign-in, secret and checkout pages, not look-alikes', () => {
    expect(isNeverResume('/balance/abc')).toBe(true);
    expect(isNeverResume('/checkout/delivery')).toBe(true);
    expect(isNeverResume('/wholesaler-access')).toBe(true);
    expect(isNeverResume('/account?from=x')).toBe(true);
    expect(isNeverResume('/admin?tab=x&access_token=y')).toBe(true);
    expect(isNeverResume('/accounts-guide')).toBe(false);
    expect(isNeverResume('/admin?tab=inventory')).toBe(false);
    expect(isNeverResume('/cart')).toBe(false);
  });

  it('saveLocation skips them', () => {
    localStorage.clear();
    saveLocation('/balance/abc');
    expect(readSavedLocation()).toBeNull();
    saveLocation('/shop');
    expect(readSavedLocation()).toBe('/shop');
  });
});

describe('Fix 97: place memory', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('readPlace forgets a value after 3 hours', () => {
    writePlace('scroll.lot.a', 900);
    vi.setSystemTime(Date.now() + PLACE_MAX_AGE_MS - 1000);
    expect(readPlace<number>('scroll.lot.a')).toBe(900);
    vi.setSystemTime(Date.now() + 2000);
    expect(readPlace<number>('scroll.lot.a')).toBeNull();
    expect(localStorage.getItem('naeems.place.v2.scroll.lot.a')).toBeNull();
  });

  it('prunePlaces keeps the newest 80 and drops old ones', () => {
    for (let i = 0; i < 100; i += 1) {
      writePlace(`k${i}`, i);
      vi.setSystemTime(Date.now() + 1000);
    }
    prunePlaces();
    const kept = Object.keys(localStorage).filter((k) => k.startsWith('naeems.place.v2.'));
    expect(kept).toHaveLength(80);
    expect(readPlace<number>('k99')).toBe(99);
    expect(readPlace<number>('k19')).toBeNull();
    vi.setSystemTime(Date.now() + PLACE_MAX_AGE_MS + 1);
    prunePlaces();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('naeems.place.v2.'))).toHaveLength(0);
  });

  it('clearAllPlaces removes only remembered places', () => {
    writePlace('location', LOT);
    writePlace('state.inventory.lots.query', 'L-');
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('naeems.place.scroll.old', '5');
    clearAllPlaces();
    expect(readSavedLocation()).toBeNull();
    expect(readPlace<string>('state.inventory.lots.query')).toBeNull();
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(localStorage.getItem('naeems.place.scroll.old')).toBe('5');
  });
});
