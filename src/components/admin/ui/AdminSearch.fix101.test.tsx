import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_SEARCH_DELAY_MS, AdminSearch } from './AdminUi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const sent: string[] = [];
let setOutside: (value: string) => void = () => undefined;

function Harness() {
  const [value, setValue] = useState('serum');
  setOutside = setValue;
  return (
    <AdminSearch
      value={value}
      onChange={(next) => {
        sent.push(next);
        setValue(next);
      }}
      placeholder="Search"
      label="Search"
      delayMs={ADMIN_SEARCH_DELAY_MS}
    />
  );
}

function input(): HTMLInputElement {
  const el = container.querySelector('input');
  if (!el) throw new Error('no input');
  return el;
}

/** Types like a key press: React listens for the native input event. */
function typeText(text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('Fix 101 Part 4 — admin search waits 250 ms before refiltering', () => {
  it('the box shows every letter at once; the list hears only the final text, once, after the pause', () => {
    expect(input().value).toBe('serum');
    typeText('s');
    typeText('su');
    typeText('sun');
    expect(input().value).toBe('sun');
    expect(sent).toEqual([]);
    act(() => vi.advanceTimersByTime(ADMIN_SEARCH_DELAY_MS - 1));
    expect(sent).toEqual([]);
    act(() => vi.advanceTimersByTime(1));
    expect(sent).toEqual(['sun']);
    expect(input().value).toBe('sun');
  });

  it('a search restored from outside (Back, remembered place) shows at once and cancels a waiting one', () => {
    typeText('cle');
    act(() => setOutside('cream'));
    expect(input().value).toBe('cream');
    act(() => vi.advanceTimersByTime(ADMIN_SEARCH_DELAY_MS * 2));
    expect(sent).toEqual([]);
    expect(input().value).toBe('cream');
  });

  it('a text still waiting when the screen closes is dropped', () => {
    typeText('gel');
    act(() => root.unmount());
    root = createRoot(container);
    act(() => vi.advanceTimersByTime(ADMIN_SEARCH_DELAY_MS * 2));
    expect(sent).toEqual([]);
    act(() => root.render(<Harness />));
  });
});
