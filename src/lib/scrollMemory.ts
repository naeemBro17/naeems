import { Action } from '@remix-run/router';

/**
 * Remembers the scroll position of every history entry the shopper has
 * left, keyed by react-router's per-entry `location.key` — the same key a
 * Back (phone or in-app) lands on again, so "come back to exactly where you
 * were" works for every page and every list without each page keeping its
 * own flag. Written by lib/appHistory.ts at the moment a navigation leaves an
 * entry (before the new page renders, so window.scrollY is still the old
 * page's), read by PageTransition's ScrollRestorer when a page mounts from a
 * Back. Mirrored into sessionStorage so a reload in the middle of browsing
 * still finds it; a storage failure (private mode, quota) just means memory-
 * only for this tab.
 */
const STORAGE_KEY = 'nph_scroll_by_entry';
/** Plenty for any real browsing session; oldest entries are dropped first. */
const MAX_ENTRIES = 60;

function load(): Map<string, number> {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const entries = parsed.filter(
      (item): item is [string, number] =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        typeof item[1] === 'number'
    );
    return new Map(entries);
  } catch {
    return new Map();
  }
}

const memory = load();

function persist(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(memory.entries())));
  } catch {
    // Memory-only for this tab — still correct until a reload.
  }
}

export function rememberScroll(entryKey: string, y: number): void {
  // Delete first so re-saving an entry moves it to the newest end.
  memory.delete(entryKey);
  memory.set(entryKey, Math.max(0, Math.round(y)));
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
  persist();
}

export function recallScroll(entryKey: string): number | null {
  return memory.get(entryKey) ?? null;
}

export function forgetScroll(entryKey: string): void {
  if (memory.delete(entryKey)) persist();
}

/**
 * How this document itself was loaded. A reload or a fresh open always
 * starts at the top; only arriving through the browser's Back/Forward
 * (e.g. Back from another site into this one) may restore a saved position.
 * The router can't tell these apart — it reports every first page as a
 * "Pop", which is why a refresh used to jump back down (Batch 23 Part 2).
 */
export function documentLoadWasTraverse(): boolean {
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return entry?.type === 'back_forward';
}

/** True until this document has made its first navigation: the page it
 *  opened on, whose "Pop" is really a reload or fresh open, not a Back.
 *  Cleared by lib/appHistory.ts as the first navigation leaves that page. */
let firstPageOfDocument = true;

export function isFirstPageOfDocument(): boolean {
  return firstPageOfDocument;
}

export function markDocumentNavigated(): void {
  firstPageOfDocument = false;
}

/**
 * Fix 101: the one test for "the shopper really came Back (or Forward) to
 * this entry". The router reports a reload or fresh open as a "Pop" too, and
 * the scroll memory above survives a reload in sessionStorage, so "Pop with a
 * remembered spot" alone mistook every reload for a Back (the shop grid then
 * drew every card at once). A Pop counts only after this document has
 * navigated, or when the document itself was opened by the browser's
 * Back/Forward.
 */
export function isRealBack(navigationType: Action, firstPage: boolean = isFirstPageOfDocument()): boolean {
  return navigationType === Action.Pop && (!firstPage || documentLoadWasTraverse());
}
