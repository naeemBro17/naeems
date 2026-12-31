/**
 * Batch 52 Part 4 — leaving Facebook's in-app browser.
 *
 * Links opened from Facebook, Messenger or Instagram open inside their own
 * browser, where Google login does not work (Google blocks it). Fix 173: the
 * page no longer jumps to Chrome by itself (that made the app ask "You're
 * leaving our app" the moment a visitor arrived). Instead a calm box at the
 * top, and the Google login help, invite the visitor to open Chrome on
 * Android (a button) or Safari on iPhone (a short how-to).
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

/** Opens this address in Chrome (Android). Only ever from a tap. */
export function reopenInChrome(): void {
  window.location.href = androidChromeIntentUrl(window.location.href);
}

export function barClosed(): boolean {
  return readFlag(CLOSED_KEY);
}

export function closeBar(): void {
  writeFlag(CLOSED_KEY);
}

/* The help sheet can be asked for from anywhere (the Google login buttons). */
type Listener = () => void;
const listeners = new Set<Listener>();

export function onInAppHelpRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Google login was tapped inside an in-app browser: the help sheet opens
 * (it explains why, and on Android has the button that opens Chrome).
 */
export function requestInAppHelp(): void {
  listeners.forEach((l) => l());
}
