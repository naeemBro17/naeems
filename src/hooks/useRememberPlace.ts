import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Fix 96 Part D: "remember my place" on the admin lists. Small values
 * (search text, the chosen filter, the scroll position) are kept for this
 * browser tab only (sessionStorage: a reload keeps them, closing the tab
 * clears them). Never used for money data. If storage is blocked the lists
 * simply start fresh, as before.
 */
const PREFIX = 'naeems.place.';

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    sessionStorage.setItem(PREFIX + key, value);
  } catch {
    return;
  }
}

/** Remembers a small value (search text, selected filter, selected tab) for this browser tab. */
export function usePersistedState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = readSession(key);
    if (raw === null) return initial;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return initial;
    }
  });
  const update = useCallback(
    (next: T) => {
      setValue(next);
      writeSession(key, JSON.stringify(next));
    },
    [key]
  );
  return [value, update];
}

/** The admin pages scroll the whole window (the sidebar is sticky). */
export function pageScroller(): HTMLElement | null {
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * Remembers how far the admin content area was scrolled for one screen and puts it back
 * when the screen is shown again. `ready` must become true once the list has loaded.
 * `getEl` must return the element that really scrolls (not always the window).
 */
export function useRememberScroll(key: string, getEl: () => HTMLElement | null, ready: boolean): void {
  const restored = useRef(false);

  useLayoutEffect(() => {
    if (!ready || restored.current) return;
    const el = getEl();
    if (!el) return;
    const saved = Number(readSession(`scroll.${key}`));
    if (Number.isFinite(saved) && saved > 0) {
      el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.clientHeight));
    }
    restored.current = true;
  }, [key, getEl, ready]);

  useEffect(() => {
    const el = getEl();
    if (!el) return undefined;
    // The page's own scroller sends its scroll events to the window.
    const target: HTMLElement | Window = el === document.scrollingElement || el === document.documentElement ? window : el;
    let timer = 0;
    const onScroll = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => writeSession(`scroll.${key}`, String(el.scrollTop)), 150);
    };
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      target.removeEventListener('scroll', onScroll);
    };
  }, [key, getEl]);
}

/** Saves the page's scroll at once (right before opening a detail screen,
 *  so a quick tap after scrolling is not lost to the short wait above). */
export function savePageScrollNow(key: string): void {
  const el = pageScroller();
  if (el) writeSession(`scroll.${key}`, String(el.scrollTop));
}

/** The usual case: the admin page itself scrolls. */
export function useRememberPageScroll(key: string, ready: boolean): void {
  const getEl = useCallback(() => pageScroller(), []);
  useRememberScroll(key, getEl, ready);
}
