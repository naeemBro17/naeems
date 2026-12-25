import { readPlace, writePlace } from './placeMemory';

/**
 * Fix 97 Part 2: come back to the same place after the phone threw the app
 * away. Only the address is remembered (3 hours, cleared on sign-out); the
 * cart, the wallet, sign-in and orders are not touched. The decision is a
 * pure function so its safety rules are unit-tested (lib/fix97.test.ts).
 */
const LOCATION_KEY = 'location';

export type NavType = 'navigate' | 'reload' | 'back_forward' | 'prerender' | 'unknown';

export interface ResumeInput {
  pathname: string;
  search: string;
  hash: string;
  saved: string | null;
  navType: NavType;
  standalone: boolean;
  alreadyDecided: boolean;
}

/**
 * Never saved or resumed (from App.tsx's route table): the admin and
 * wholesaler sign-in pages, the customer sign-in / account page, the secret
 * due-balance link, the checkout steps and the order success page.
 */
const NEVER_PREFIXES: string[] = ['/admin-access', '/wholesaler-access', '/account', '/balance/', '/checkout/'];

/** Anything carrying a sign-in code or token in its address. */
const TOKEN_PARAM = /[?&#](code|token|access_token|refresh_token|type|otp)=/i;

export function isNeverResume(path: string): boolean {
  if (TOKEN_PARAM.test(path)) return true;
  return NEVER_PREFIXES.some((prefix) => {
    if (prefix.endsWith('/')) return path.startsWith(prefix);
    if (!path.startsWith(prefix)) return false;
    const next = path.charAt(prefix.length);
    return next === '' || next === '/' || next === '?' || next === '#';
  });
}

/** Pure decision: returns the place to go to, or null to stay where the link took us. */
export function decideResume(input: ResumeInput): string | null {
  if (input.alreadyDecided || !input.saved) return null;
  const here = `${input.pathname}${input.search}`;
  if (input.saved === here || isNeverResume(input.saved)) return null;

  // Fix 147: only a reload or a history restore resumes. A fresh launch
  // (also of the installed app) always opens where the link points.
  const restored = input.navType === 'reload' || input.navType === 'back_forward';
  if (!restored) return null;

  const onAdminStart = input.pathname === '/admin' && input.search === '' && input.hash === '';
  if (onAdminStart) return input.saved.startsWith('/admin') ? input.saved : null;

  const onShopStart = input.pathname === '/' && input.search === '' && input.hash === '';
  if (onShopStart) return input.saved.startsWith('/admin') ? null : input.saved;
  return null;
}

export function readNavType(): NavType {
  const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const type = entry?.type;
  return type === 'navigate' || type === 'reload' || type === 'back_forward' || type === 'prerender' ? type : 'unknown';
}

export function isStandalone(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
}

export function readSavedLocation(): string | null {
  return readPlace<string>(LOCATION_KEY);
}

export function saveLocation(path: string): void {
  if (isNeverResume(path)) return;
  writePlace(LOCATION_KEY, path);
}

/** Where an address's own page scroll is kept (for the screen a resume opens). */
export function locationScrollKey(path: string): string {
  return `scroll.loc.${path}`;
}
