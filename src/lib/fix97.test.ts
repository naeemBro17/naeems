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

describe('Fix 97 / Fix 147: decideResume', () => {
  it('admin start after a reload or a history restore goes to the saved admin place', () => {
    expect(decideResume(input({ navType: 'reload' }))).toBe(LOT);
    expect(decideResume(input({ navType: 'back_forward' }))).toBe(LOT);
  });

  it('Fix 147: a fresh launch never resumes, in the admin or in the shop, installed or not', () => {
    for (const navType of ['navigate', 'prerender', 'unknown'] as const) {
      for (const standalone of [false, true]) {
        expect(decideResume(input({ navType, standalone })), `admin ${navType} ${standalone}`).toBeNull();
        expect(
          decideResume(input({ pathname: '/', saved: '/product/vitamin-c-serum', navType, standalone })),
          `shop ${navType} ${standalone}`,
        ).toBeNull();
      }
    }
  });

  it('Fix 147: "View site" (a full load of /) with a saved admin place opens the shop Home', () => {
    expect(decideResume(input({ pathname: '/', saved: LOT, navType: 'navigate' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', saved: LOT, navType: 'navigate', standalone: true }))).toBeNull();
  });

  it('Fix 147: a saved admin place is never offered on the shop start', () => {
    for (const navType of ['reload', 'back_forward'] as const) {
      expect(decideResume(input({ pathname: '/', saved: LOT, navType }))).toBeNull();
      expect(decideResume(input({ pathname: '/', saved: '/admin', navType, standalone: true }))).toBeNull();
    }
  });

  it('admin start with no saved place (missing or expired) stays', () => {
    expect(decideResume(input({ saved: null, navType: 'reload' }))).toBeNull();
  });

  it('admin start with a saved shop place stays on the admin start', () => {
    expect(decideResume(input({ saved: '/product/vitamin-c-serum', navType: 'reload' }))).toBeNull();
    expect(decideResume(input({ saved: '/product/vitamin-c-serum', navType: 'back_forward' }))).toBeNull();
  });

  it('shop start after a reload or a browser restore goes back', () => {
    const shop = { pathname: '/', saved: '/product/vitamin-c-serum' };
    expect(decideResume(input({ ...shop, navType: 'reload' }))).toBe('/product/vitamin-c-serum');
    expect(decideResume(input({ ...shop, navType: 'back_forward' }))).toBe('/product/vitamin-c-serum');
    expect(decideResume(input({ ...shop, navType: 'reload', standalone: true }))).toBe('/product/vitamin-c-serum');
  });

  it('a never-resume saved place is never opened', () => {
    for (const saved of ['/balance/abc123secret', '/checkout/success', '/admin-access', '/account', '/shop?code=xyz']) {
      expect(decideResume(input({ pathname: '/', saved, navType: 'reload' })), saved).toBeNull();
    }
  });

  it('a saved place equal to here does nothing', () => {
    expect(
      decideResume(input({ search: '?tab=inventory&inv=lot&lot=11111111-2222-4333-8444-555555555555', navType: 'reload' })),
    ).toBeNull();
  });

  it('any other address (a shared link) is never moved', () => {
    expect(decideResume(input({ pathname: '/product/other', navType: 'reload', standalone: true }))).toBeNull();
    expect(decideResume(input({ pathname: '/admin', search: '?tab=orders', navType: 'reload' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', search: '?utm_source=facebook', navType: 'reload' }))).toBeNull();
    expect(decideResume(input({ pathname: '/', hash: '#top', navType: 'reload', saved: '/shop' }))).toBeNull();
  });

  it('decides only once', () => {
    expect(decideResume(input({ alreadyDecided: true, navType: 'reload' }))).toBeNull();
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
