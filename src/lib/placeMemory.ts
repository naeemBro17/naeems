/**
 * Fix 97: "remember my place". Small values (a screen's scroll position, its
 * search text and chosen filter, the last address) are kept in localStorage
 * with the time they were written, so they survive the phone throwing the
 * tab or the installed app away. Each one is forgotten after 3 hours and all
 * of them on sign-out. Never used for money data, the cart or the wallet.
 * If storage is blocked the screens simply start fresh, as before.
 */
const PREFIX = 'naeems.place.v2.';
export const PLACE_MAX_AGE_MS = 3 * 60 * 60 * 1000;
const MAX_ENTRIES = 80;

interface Stamped<T> {
  t: number;
  v: T;
}

export function readPlace<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Stamped<T>;
    if (typeof parsed.t !== 'number' || Date.now() - parsed.t > PLACE_MAX_AGE_MS) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    return parsed.v;
  } catch {
    return null;
  }
}

export function writePlace<T>(key: string, value: T): void {
  try {
    const stamped: Stamped<T> = { t: Date.now(), v: value };
    localStorage.setItem(PREFIX + key, JSON.stringify(stamped));
  } catch {
    return;
  }
}

/** Removes old entries and keeps at most MAX_ENTRIES. Called once at app start. */
export function prunePlaces(): void {
  try {
    const entries: { key: string; t: number }[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(PREFIX)) continue;
      let t = 0;
      try {
        t = (JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Stamped<unknown>>).t ?? 0;
      } catch {
        t = 0;
      }
      entries.push({ key, t });
    }
    const now = Date.now();
    entries.sort((a, b) => b.t - a.t);
    entries.forEach((entry, index) => {
      if (now - entry.t > PLACE_MAX_AGE_MS || index >= MAX_ENTRIES) localStorage.removeItem(entry.key);
    });
  } catch {
    return;
  }
}

/** Forgets every remembered place (used on sign-out). */
export function clearAllPlaces(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    return;
  }
}

export function getScroller(): HTMLElement {
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

function isPageScroller(el: HTMLElement): boolean {
  return el === document.scrollingElement || el === document.documentElement || el === document.body;
}

const CANCEL_EVENTS = ['touchstart', 'wheel', 'keydown', 'pointerdown'] as const;

/** The restore now moving the page itself: a newer one (the screen's own,
 *  started after the address-level one) takes over instead of fighting it. */
let pageRestoreStop: (() => void) | null = null;

/**
 * Puts a screen back at `target` pixels, even when the content grows after the screen is shown
 * (data arriving late). It keeps trying every frame until the page is tall enough and has stayed
 * there for a moment, or `maxMs` has passed. It stops at once when the person touches, scrolls or
 * presses a key, so it never fights the finger. `onStop` is called once when it stops, for any
 * reason. Returns a function that stops it.
 */
export function restoreScrollWhenReady(
  getEl: () => HTMLElement | null,
  target: number,
  maxMs = 3000,
  onStop?: () => void
): () => void {
  if (!(target > 0)) {
    onStop?.();
    return () => undefined;
  }
  let done = false;
  let frame = 0;
  let reachedAt = 0;
  const started = performance.now();
  const first = getEl();
  const onPage = first !== null && isPageScroller(first);

  const stop = (): void => {
    if (done) return;
    done = true;
    window.cancelAnimationFrame(frame);
    CANCEL_EVENTS.forEach((name) => window.removeEventListener(name, stop));
    if (onPage && pageRestoreStop === stop) pageRestoreStop = null;
    onStop?.();
  };
  if (onPage) {
    pageRestoreStop?.();
    pageRestoreStop = stop;
  }
  CANCEL_EVENTS.forEach((name) => window.addEventListener(name, stop, { passive: true }));

  const tick = (): void => {
    if (done) return;
    const now = performance.now();
    const el = getEl();
    if (el) {
      const room = Math.max(0, el.scrollHeight - el.clientHeight);
      const want = Math.min(target, room);
      if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want;
      if (room >= target) {
        if (reachedAt === 0) reachedAt = now;
        if (now - reachedAt > 250) {
          stop();
          return;
        }
      } else {
        reachedAt = 0;
      }
    }
    if (now - started > maxMs) {
      stop();
      return;
    }
    frame = window.requestAnimationFrame(tick);
  };
  frame = window.requestAnimationFrame(tick);
  return stop;
}

/**
 * Watches the scroll position of an element (or the window when the page itself scrolls).
 * It remembers the LAST position seen while the screen is on show, writes it after a short pause,
 * and writes it again at once when the screen is left, the app goes to the background or the page
 * is closed. Scroll events while `isPaused()` is true (a restore still moving the page) are not
 * counted, and nothing is written if no counted scroll happened, so a half-way position never
 * replaces a good saved one. Returns a function that does the final write and removes every listener.
 */
export function watchScroll(
  getEl: () => HTMLElement | null,
  onSave: (top: number) => void,
  isPaused: () => boolean = () => false
): () => void {
  const el = getEl();
  if (!el) return () => undefined;
  const target: Window | HTMLElement = isPageScroller(el) ? window : el;
  let last = el.scrollTop;
  let moved = false;
  let timer = 0;
  let leaving = false;

  const onScroll = (): void => {
    if (leaving || isPaused()) return;
    last = el.scrollTop;
    moved = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => onSave(last), 150);
  };
  const flush = (): void => {
    window.clearTimeout(timer);
    if (moved) onSave(last);
  };
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };

  target.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', flush);

  return () => {
    leaving = true;
    flush();
    target.removeEventListener('scroll', onScroll);
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('pagehide', flush);
  };
}
