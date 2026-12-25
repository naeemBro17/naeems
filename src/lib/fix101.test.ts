import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Action } from '@remix-run/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_RELOAD_WINDOW_MS, claimChunkReload, installChunkReload, isMissingChunkError } from './chunkReload';
import { isFirstPageOfDocument, isRealBack, markDocumentNavigated } from './scrollMemory';

function documentLoadedAs(type: string): void {
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as unknown as PerformanceEntry]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Fix 101 Part 1 — isRealBack', () => {
  it('a reload or fresh open is never a Back, even though the router calls it a Pop', () => {
    documentLoadedAs('reload');
    expect(isRealBack(Action.Pop, true)).toBe(false);
    documentLoadedAs('navigate');
    expect(isRealBack(Action.Pop, true)).toBe(false);
  });

  it('the first page counts as a Back only when the browser itself opened it by Back/Forward', () => {
    documentLoadedAs('back_forward');
    expect(isRealBack(Action.Pop, true)).toBe(true);
  });

  it('a Pop after this document has navigated is a real Back; Push and Replace never are', () => {
    documentLoadedAs('reload');
    expect(isRealBack(Action.Pop, false)).toBe(true);
    expect(isRealBack(Action.Push, false)).toBe(false);
    expect(isRealBack(Action.Replace, false)).toBe(false);
  });

  it('the shared first-page flag clears on the first navigation and stays cleared', () => {
    documentLoadedAs('reload');
    expect(isFirstPageOfDocument()).toBe(true);
    expect(isRealBack(Action.Pop)).toBe(false);
    markDocumentNavigated();
    expect(isFirstPageOfDocument()).toBe(false);
    expect(isRealBack(Action.Pop)).toBe(true);
    markDocumentNavigated();
    expect(isFirstPageOfDocument()).toBe(false);
  });
});

describe('Fix 101 Part 2 — reload once for a code file gone after a deploy', () => {
  function memoryStore(): { getItem(key: string): string | null; setItem(key: string, value: string): void } {
    const map = new Map<string, string>();
    return {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
    };
  }

  it('fires once, never twice within 60 s, and again after the minute has passed', () => {
    const store = memoryStore();
    const start = 1_000_000;
    expect(claimChunkReload(start, store)).toBe(true);
    expect(claimChunkReload(start + 1, store)).toBe(false);
    expect(claimChunkReload(start + CHUNK_RELOAD_WINDOW_MS - 1, store)).toBe(false);
    expect(claimChunkReload(start + CHUNK_RELOAD_WINDOW_MS, store)).toBe(true);
    expect(claimChunkReload(start + CHUNK_RELOAD_WINDOW_MS + 10, store)).toBe(false);
  });

  it('never reloads when the time cannot be stored (a loop could not be stopped)', () => {
    expect(claimChunkReload(1, null)).toBe(false);
    const broken = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(claimChunkReload(1, broken)).toBe(false);
  });

  it('a page that reloads keeps the guard: the listener reloads once, then lets the error show', () => {
    window.sessionStorage.clear();
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
    installChunkReload();
    const first = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(first);
    expect(first.defaultPrevented).toBe(true);
    const second = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('knows the browsers\' wording for a missing code file, and nothing else', () => {
    expect(isMissingChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/AdminPage-abc.js'))).toBe(true);
    expect(isMissingChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isMissingChunkError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isMissingChunkError(new Error('Network request failed'))).toBe(false);
    expect(isMissingChunkError(undefined)).toBe(false);
  });
});

describe('Fix 101 Part 1 — "lazy" reaches the browser before the photo address', () => {
  // React sets an <img>'s attributes in the order they are written. With
  // src first, Chrome starts downloading at once whenever the page is fast
  // (a second visit, code already on the phone) and only then sees
  // loading="lazy": a reload of /shop downloaded all ~145 card photos
  // (~2.3 MB) instead of the ~22 on screen. loading= must come before src=.
  it('every <img> in src/ that has loading= writes it before src=', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.tsx')) {
          const text = readFileSync(path, 'utf8');
          for (const match of text.matchAll(/<img\b([\s\S]*?)\/>/g)) {
            const body = match[1];
            const src = body.search(/\ssrc=/);
            const loading = body.search(/\sloading=/);
            if (src !== -1 && loading !== -1 && src < loading) {
              offenders.push(`${path}:${text.slice(0, match.index).split('\n').length}`);
            }
          }
        }
      }
    };
    walk('src');
    expect(offenders).toEqual([]);
  });
});
