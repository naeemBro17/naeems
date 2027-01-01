import { currentInApp, type InAppInfo } from './inAppBrowser';
import { keepCarriedCart } from './cartCarry';
import { readGuestClaims, saveGuestClaim } from './guestCheckout';
import { supabase } from './supabase';

/**
 * Fix 174: this phone's side of notifications. A phone counts as "on" only
 * when three things agree: the person allowed it, the browser has an
 * address to send to, and the shop has saved that address under this
 * browser's own random key. Nothing here ever asks for permission by
 * itself: turnOnPush() runs only from a tap.
 */

export type PushStatus =
  /** Not looked yet. */
  | 'unknown'
  /** This browser can't, or the shop's side is not set up yet. */
  | 'unsupported'
  | 'off'
  /** The person said "Block"; only the browser's own settings undo it. */
  | 'blocked'
  | 'on';

export interface PushState {
  status: PushStatus;
  orderUpdates: boolean;
  offers: boolean;
}

interface SavedChoices {
  order_updates: boolean;
  offers: boolean;
}

const KEY = 'nph_push_key';
const SEEN = 'nph_push_seen';
/** "Seen today" is told to the shop at most this often. */
const TOUCH_EVERY_MS = 12 * 60 * 60 * 1000;
const WORKER_WAIT_MS = 10_000;

let state: PushState = { status: 'unknown', orderUpdates: true, offers: false };
const listeners = new Set<() => void>();

export function pushState(): PushState {
  return state;
}

export function subscribePush(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: Partial<PushState>): void {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage refused: notifications simply stay off here.
  }
}

/** This browser's own key, or null until it was turned on once. */
export function pushKey(): string | null {
  return read(KEY);
}

function makeKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether this browser can show notifications at all. */
export function browserCanPush(inApp: InAppInfo = currentInApp()): boolean {
  return (
    !inApp.inApp &&
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64Url.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const left = new Uint8Array(a);
  return left.length === b.length && left.every((v, i) => v === b[i]);
}

let shopKey: string | null = null;
/** The shop's public sending key; null before the database update ran. */
async function fetchShopKey(): Promise<string | null> {
  if (shopKey) return shopKey;
  const { data, error } = await supabase.rpc('push_public_key');
  if (error || typeof data !== 'string' || data === '') return null;
  shopKey = data;
  return shopKey;
}

async function worker(): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), WORKER_WAIT_MS)),
  ]);
}

function applyChoices(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) return false;
  const saved = row as SavedChoices;
  setState({ status: 'on', orderUpdates: saved.order_updates === true, offers: saved.offers === true });
  return true;
}

/** Gets (or makes) the browser's address and saves it with the shop. */
async function connect(shop: string): Promise<boolean> {
  const reg = await worker();
  if (!reg) return false;
  const wanted = keyBytes(shop);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, wanted)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
  const { endpoint, keys } = sub.toJSON();
  const key = pushKey() ?? makeKey();
  const { data, error } = await supabase.rpc('push_save_device', {
    p_key: key,
    p_endpoint: endpoint ?? '',
    p_p256dh: keys?.p256dh ?? '',
    p_auth: keys?.auth ?? '',
  });
  if (error) return false;
  write(KEY, key);
  write(SEEN, String(Date.now()));
  return applyChoices(data);
}

/** Orders placed on this browser without login: this phone follows them. */
export async function linkGuestOrders(): Promise<void> {
  const key = pushKey();
  const claims = readGuestClaims();
  if (!key || claims.length === 0) return;
  await supabase.rpc('push_link_orders', { p_key: key, p_claims: claims });
}

let lastUser: string | null | undefined;

/**
 * On opening the app and when somebody signs in or out: finds out whether
 * this phone is on, tells the shop who is signed in, and quietly mends a
 * lost address (the person has already allowed it).
 */
export async function syncPush(userId: string | null): Promise<void> {
  if (!browserCanPush()) {
    setState({ status: 'unsupported' });
    return;
  }
  try {
    const shop = await fetchShopKey();
    if (!shop) {
      setState({ status: 'unsupported' });
      return;
    }
    if (Notification.permission === 'denied') {
      setState({ status: 'blocked' });
      return;
    }
    const key = pushKey();
    if (Notification.permission !== 'granted' || !key) {
      setState({ status: 'off' });
      return;
    }
    const userChanged = lastUser !== undefined && lastUser !== userId;
    lastUser = userId;
    const reg = await worker();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub || !sameKey(sub.options.applicationServerKey, keyBytes(shop))) {
      if (!(await connect(shop))) setState({ status: 'off' });
      return;
    }
    const seen = Number(read(SEEN) ?? 0);
    if (state.status === 'on' && !userChanged && Date.now() - seen < TOUCH_EVERY_MS) return;
    const { data, error } = await supabase.rpc('push_touch', { p_key: key });
    if (error) {
      setState({ status: 'off' });
      return;
    }
    write(SEEN, String(Date.now()));
    // The shop dropped this phone (it did not answer once): save it again.
    if (!applyChoices(data) && !(await connect(shop))) setState({ status: 'off' });
  } catch {
    setState({ status: 'off' });
  }
}

export type TurnOnResult = 'on' | 'blocked' | 'dismissed' | 'failed';

/** From a tap: asks the phone's own question, then saves this phone. */
export async function turnOnPush(): Promise<TurnOnResult> {
  if (!browserCanPush()) return 'failed';
  try {
    // First, straight from the tap: some browsers refuse it any later.
    const answer = await Notification.requestPermission();
    if (answer === 'denied') {
      setState({ status: 'blocked' });
      return 'blocked';
    }
    if (answer !== 'granted') return 'dismissed';
    const shop = await fetchShopKey();
    if (!shop || !(await connect(shop))) return 'failed';
    await linkGuestOrders();
    return 'on';
  } catch {
    return 'failed';
  }
}

export async function savePushChoices(next: { orderUpdates?: boolean; offers?: boolean }): Promise<boolean> {
  const key = pushKey();
  if (!key) return false;
  const { data, error } = await supabase.rpc('push_set', {
    p_key: key,
    p_order_updates: next.orderUpdates ?? null,
    p_offers: next.offers ?? null,
  });
  return !error && applyChoices(data);
}

/** The words after a "yes" that did not work out. */
export function turnOnProblem(result: TurnOnResult): string | null {
  if (result === 'blocked') return "Your browser is blocking our messages. Allow notifications for this site in the browser's settings.";
  if (result === 'failed') return 'That did not work. Please try again in a moment.';
  return null;
}

/* ------------------------------------------------------------------ */
/* What came in with the address (read once, before anything draws)     */
/* ------------------------------------------------------------------ */

const FOLLOW = 'nph_follow_code';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ArrivalLink {
  /** The address without the private parts. */
  clean: string;
  tapped: string | null;
  follow: string | null;
  /** Fix 175: the cart that came along (lib/cartCarry.ts). */
  cart: string | null;
}

/** "?n=" = this notification was tapped; "?follow=" = came from Messenger. */
export function readArrival(pathname: string, search: string): ArrivalLink {
  const params = new URLSearchParams(search);
  const n = params.get('n');
  const code = params.get('follow');
  params.delete('n');
  const cart = params.get('cart');
  params.delete('follow');
  params.delete('cart');
  const rest = params.toString();
  return {
    clean: `${pathname}${rest === '' ? '' : `?${rest}`}`,
    tapped: n !== null && UUID.test(n) ? n : null,
    follow: code !== null && /^[0-9a-f]{64}$/.test(code) ? code : null,
    cart: cart !== null && cart !== '' ? cart : null,
  };
}

/** Called first thing in main.tsx, so neither the page trackers nor a
 *  shared link ever see these. */
export function captureArrival(): void {
  const { pathname, search, hash } = window.location;
  if (!/[?&](n|follow|cart)=/.test(search)) return;
  const link = readArrival(pathname, search);
  window.history.replaceState(window.history.state, '', `${link.clean}${hash}`);
  // Still inside Messenger (a reload there): nothing has arrived anywhere.
  if (currentInApp().inApp) return;
  if (link.cart) keepCarriedCart(link.cart);
  if (link.follow) {
    try {
      sessionStorage.setItem(FOLLOW, link.follow);
    } catch {
      // Without storage she can still turn it on; only this order is missed.
    }
  }
  if (link.tapped) void supabase.rpc('push_tapped', { p_id: link.tapped }).then(() => undefined);
}

export function waitingFollowCode(): string | null {
  try {
    return sessionStorage.getItem(FOLLOW);
  } catch {
    return null;
  }
}

export function dropFollowCode(): void {
  try {
    sessionStorage.removeItem(FOLLOW);
  } catch {
    // Nothing to do.
  }
}

/** Fix 175: the code also hands over the right to add that order to an
 *  account. Kept like an order placed on this browser, so logging in picks
 *  it up (GuestOrderClaim), also after the trip to Google and back. */
let claiming: Promise<void> | null = null;
export function claimWithCode(): Promise<void> {
  const code = waitingFollowCode();
  if (!code) return Promise.resolve();
  claiming ??= Promise.resolve(supabase.rpc('follow_code_claim', { p_code: code })).then(
    ({ data }) => {
      if (typeof data !== 'object' || data === null) return;
      const c = data as Record<string, unknown>;
      if (typeof c.order_id === 'string' && typeof c.token === 'string') saveGuestClaim({ order_id: c.order_id, token: c.token });
    },
    () => undefined
  );
  return claiming;
}

/** This phone follows the order the code stands for. */
export async function followWithCode(): Promise<void> {
  const key = pushKey();
  const code = waitingFollowCode();
  if (!key || !code) return;
  dropFollowCode();
  await supabase.rpc('push_follow', { p_key: key, p_code: code });
}

/* ------------------------------------------------------------------ */
/* "Not now" is remembered                                              */
/* ------------------------------------------------------------------ */

const NOT_NOW = 'nph_push_notnow';
/** Fix 175: from our own "Yes": parcel news and offers, both on. */
export async function turnOnAll(): Promise<TurnOnResult> {
  const result = await turnOnPush();
  if (result === 'on') await savePushChoices({ orderUpdates: true, offers: true });
  return result;
}

/** After this many "Not now" the question never comes again by itself. */
export const MAX_NOT_NOW = 3;

export function notNowCount(): number {
  const n = Number(read(NOT_NOW) ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function rememberNotNow(): void {
  write(NOT_NOW, String(notNowCount() + 1));
}

/* Fix 175: the installed app asks by itself when it opens, twice at most. */
const APP_ASKED = 'nph_push_app_asked';
export const APP_ASK_TIMES = 2;
export const APP_ASK_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;

export function appAskDue(status: PushStatus, offers: boolean, raw: string | null, now: number): boolean {
  if (status !== 'off' && !(status === 'on' && !offers)) return false;
  const [times, last] = (raw ?? '0:0').split(':').map(Number);
  if (!Number.isFinite(times) || !Number.isFinite(last)) return true;
  // Already gets parcel news: one question about offers is enough.
  if (times >= (status === 'on' ? 1 : APP_ASK_TIMES)) return false;
  return times === 0 || now - last >= APP_ASK_AGAIN_MS;
}

export function appAskedRecord(): string | null {
  return read(APP_ASKED);
}

export function rememberAppAsked(now: number = Date.now()): void {
  const times = Number((read(APP_ASKED) ?? '0').split(':')[0]) || 0;
  write(APP_ASKED, `${times + 1}:${now}`);
}
