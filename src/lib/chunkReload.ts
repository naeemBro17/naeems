/**
 * Fix 101 Part 2: the admin and PDF code is no longer pre-downloaded by the
 * offline helper. A phone still running the previous version after a new
 * deploy then asks for one of those files by its OLD name, which Vercel no
 * longer has, and the screen would break with "Failed to fetch dynamically
 * imported module". Instead the page reloads ONCE, which picks up the new
 * version and its new file names. The time of that reload is kept in
 * sessionStorage: within a minute of it, nothing reloads again, so a file
 * that is really missing shows the normal error instead of looping. Unsaved
 * New order drafts survive a reload (Fix 96).
 */
const STORAGE_KEY = 'naeems.chunkReloadAt';
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

interface StampStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function sessionStore(): StampStore | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * True when a reload may happen now, and records it. False when one already
 * happened within the last minute, or when the time can't be recorded (no
 * storage: a reload could then never be told apart from a loop).
 */
export function claimChunkReload(now: number = Date.now(), store: StampStore | null = sessionStore()): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(STORAGE_KEY));
    if (Number.isFinite(last) && last > 0 && now - last >= 0 && now - last < CHUNK_RELOAD_WINDOW_MS) return false;
    store.setItem(STORAGE_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** The browsers' wording for a code file that could not be loaded. */
const MISSING_CHUNK =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export function isMissingChunkError(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  return MISSING_CHUNK.test(message);
}

/** Starts listening. Called once from main.tsx before the app renders. */
export function installChunkReload(): void {
  // Every React.lazy page and most code-on-demand go through Vite's preload
  // helper, which announces a failed file with this event first.
  window.addEventListener('vite:preloadError', (event) => {
    if (!claimChunkReload()) return;
    event.preventDefault();
    window.location.reload();
  });
  // The few plain `await import(...)` calls (no preload helper) that nothing
  // else catches.
  window.addEventListener('unhandledrejection', (event) => {
    if (!isMissingChunkError(event.reason) || !claimChunkReload()) return;
    event.preventDefault();
    window.location.reload();
  });
}
