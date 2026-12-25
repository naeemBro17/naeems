import { Action } from '@remix-run/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
