/**
 * Batch 52 Part 4 — leaving Facebook's in-app browser.
 *
 * Links opened from Facebook, Messenger or Instagram open inside their own
 * browser, where Google login does not work (Google blocks it). Fix 173: the
 * page no longer jumps to Chrome by itself (that made the app ask "You're
 * leaving our app" the moment a visitor arrived). Instead a calm box at the
 * top, and the Google login help, invite the visitor to open Chrome on
 * Android (a button) or Safari on iPhone (a short how-to). Fix 175: the
 * invitation is a pop-up that names the first-order money off, once a day
 * and at Checkout; the cart and the last order come along in the link.
 */

export type InAppPlatform = 'android' | 'ios' | 'other';

export interface InAppInfo {
  /** Inside Facebook / Messenger / Instagram's own browser. */
  inApp: boolean;
  platform: InAppPlatform;
}

/** FBAN / FBAV / FB_IAB / FB4A / FBIOS: Facebook and Messenger;
 *  "Instagram": Instagram; "Messenger" / "MessengerForiOS": Messenger. */
const IN_APP = /FBAN|FBAV|FB_IAB|FB4A|FBIOS|FBSN|Instagram|MessengerForiOS|\bMessenger\b/i;

export function detectInAppBrowser(userAgent: string): InAppInfo {
  const inApp = IN_APP.test(userAgent);
  const platform: InAppPlatform = /Android/i.test(userAgent)
    ? 'android'
    : /iPhone|iPad|iPod/i.test(userAgent)
      ? 'ios'
      : 'other';
  return { inApp, platform };
}

export type InAppApp = 'Messenger' | 'Facebook' | 'Instagram';

/** Which app the visitor is inside, so the box can name it. */
export function inAppAppName(userAgent: string): InAppApp {
  if (/Instagram/i.test(userAgent)) return 'Instagram';
  if (/Messenger|Orca/i.test(userAgent)) return 'Messenger';
  return 'Facebook';
}

/**
 * An Android "intent" link that opens the same address in Chrome; if
 * Chrome is not there, the phone goes to the normal address instead.
 */
export function androidChromeIntentUrl(href: string): string {
  const url = new URL(href);
  const scheme = url.protocol.replace(':', '');
  const rest = `${url.host}${url.pathname}${url.search}`;
  return (
    `intent://${rest}#Intent;scheme=${scheme};package=com.android.chrome;` +
    `S.browser_fallback_url=${encodeURIComponent(href)};end`
  );
}

/** The box was closed (hidden for the rest of the visit). */
const CLOSED_KEY = 'nph_inapp_bar_closed';

function readFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    sessionStorage.setItem(key, '1');
  } catch {
    // Without storage the bar just shows again next page; harmless.
  }
}

export function currentInApp(): InAppInfo {
  if (typeof navigator === 'undefined') return { inApp: false, platform: 'other' };
  return detectInAppBrowser(navigator.userAgent);
}

/**
 * Fix 175: the same address in whatever browser the phone itself uses, for
 * a phone without Chrome (Samsung Internet, for example).
 */
export function androidAnyBrowserIntentUrl(href: string): string {
  const url = new URL(href);
  const scheme = url.protocol.replace(':', '');
  return (
    `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=${scheme};` +
    'action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end'
  );
}

/** This page's address (or `path`) with what should come along to the other
 *  browser: the cart, and the last order placed here without login. */
export function carryUrl(input: { path?: string; cart: string | null; follow: string | null }): string {
  const url = new URL(input.path ?? window.location.href, window.location.origin);
  url.hash = '';
  if (input.cart) url.searchParams.set('cart', input.cart);
  if (input.follow) url.searchParams.set('follow', input.follow);
  return url.toString();
}

export function barClosed(): boolean {
  return readFlag(CLOSED_KEY);
}

export function closeBar(): void {
  writeFlag(CLOSED_KEY);
}

/* ------------------------------------------------------------------ */
/* Fix 175: the invitation to open Chrome (components/shared/InAppInvite) */
/* ------------------------------------------------------------------ */

/** Why it opened: arriving, the Checkout button, or a Google login tap. */
export type InviteReason = 'arrival' | 'checkout' | 'login';

type Listener = (reason: InviteReason) => void;
const listeners = new Set<Listener>();

export function onInAppHelpRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Google login does not work inside an in-app browser, and checkout is
 *  better in a real one: the invitation opens (it explains why). */
export function requestInAppHelp(reason: InviteReason = 'login'): void {
  listeners.forEach((l) => l(reason));
}

const DAY_KEY = 'nph_inapp_invite_day';

/** By itself at most once a day on one phone. */
export function inviteDueToday(now: Date = new Date()): boolean {
  try {
    return localStorage.getItem(DAY_KEY) !== now.toDateString();
  } catch {
    return true;
  }
}

export function markInvitedToday(now: Date = new Date()): void {
  try {
    localStorage.setItem(DAY_KEY, now.toDateString());
  } catch {
    // Without storage it may ask again; harmless.
  }
}

/** The way out was tried or refused once in this visit: from now on
 *  "order here" is offered too, so an order is never lost. */
const TRIED_KEY = 'nph_inapp_tried';

export function wayOutTried(): boolean {
  return readFlag(TRIED_KEY);
}

export function markWayOutTried(): void {
  writeFlag(TRIED_KEY);
}

let open = false;
const openListeners = new Set<() => void>();

/** Other pop-ups wait while the invitation is on the screen. */
export function inviteOpen(): boolean {
  return open;
}

export function setInviteOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  openListeners.forEach((l) => l());
}

export function subscribeInviteOpen(listener: () => void): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}
