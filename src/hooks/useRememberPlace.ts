import { useCallback, useLayoutEffect, useState } from 'react';
import { getScroller, readPlace, restoreScrollWhenReady, watchScroll, writePlace } from '../lib/placeMemory';

/**
 * Fix 96 Part D, rebuilt in Fix 97: "remember my place" on the admin lists.
 * Small values (search text, the chosen filter, the scroll position) are kept
 * in localStorage for 3 hours (lib/placeMemory.ts), so they survive a reload
 * and the phone throwing the app away; sign-out forgets them. Never used for
 * money data. If storage is blocked the lists simply start fresh, as before.
 */

/** How long a screen keeps trying to reach its old spot while its data is
 *  still arriving. A slow phone can take several seconds for a lot's three
 *  chained reads; any touch, wheel or key stops it at once. */
const RESTORE_MAX_MS = 8000;

/** Remembers a small value (search text, selected filter, selected tab). */
export function usePersistedState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => readPlace<T>(`state.${key}`) ?? initial);
  const update = useCallback(
    (next: T) => {
      setValue(next);
      writePlace(`state.${key}`, next);
    },
    [key]
  );
  return [value, update];
}

/** The admin pages scroll the whole window (the sidebar is sticky). */
export function pageScroller(): HTMLElement | null {
  return getScroller();
}

/**
 * Remembers how far one screen was scrolled and puts it back when the screen
 * is shown again. The restore starts as soon as the screen mounts and keeps
 * trying while the data arrives and the page grows. The last position seen
 * while the screen was on show is written when it is left (a layout effect
 * cleanup runs before the old content is removed), never a position the
 * browser clamped while removing it. `getEl` must be stable (useCallback)
 * and return the element that really scrolls (not always the window).
 */
export function useRememberScroll(key: string, getEl: () => HTMLElement | null): void {
  useLayoutEffect(() => {
    const saved = readPlace<number>(`scroll.${key}`);
    let restoring = saved !== null && saved > 0;
    const stopRestore = restoring
      ? restoreScrollWhenReady(getEl, saved ?? 0, RESTORE_MAX_MS, () => {
          restoring = false;
        })
      : () => undefined;
    const stopWatch = watchScroll(
      getEl,
      (top) => writePlace(`scroll.${key}`, Math.round(top)),
      () => restoring
    );
    return () => {
      stopRestore();
      stopWatch();
    };
  }, [key, getEl]);
}

/** Saves the page's scroll at once (right before opening a detail screen,
 *  so a quick tap after scrolling is not lost to the short wait). */
export function savePageScrollNow(key: string): void {
  writePlace(`scroll.${key}`, Math.round(getScroller().scrollTop));
}

/** The usual case: the admin page itself scrolls. */
export function useRememberPageScroll(key: string): void {
  useRememberScroll(key, pageScroller);
}
