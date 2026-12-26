import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/* Fix 151: the shop's colours (src/styles/tokens.css) — cream light theme,
   warm charcoal dark theme. These checks keep the two dark blocks the same,
   keep text readable, keep the page off pure white / black and keep the
   brand orange. */

const css = readFileSync('src/styles/tokens.css', 'utf8');

/** The text between the `{` after `start` and its matching `}`. */
function blockAfter(start: string): string {
  const at = css.indexOf(start);
  if (at < 0) throw new Error(`not found: ${start}`);
  const open = css.indexOf('{', at + start.length - 1);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}') depth--;
    if (depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed: ${start}`);
}

function props(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of noComments.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim().replace(/\s+/g, ' '));
  return out;
}

const light = props(blockAfter(':root {'));
const darkAttr = props(blockAfter(":root[data-theme='dark'] {"));
const darkMedia = props(blockAfter(":root:not([data-theme='light']) {"));
/** Dark mode only overrides some tokens; the rest come from :root. */
const dark = new Map<string, string>([...light, ...darkAttr]);

function hex(themeTokens: Map<string, string>, name: string): string {
  const v = themeTokens.get(name);
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${name} is not a #RRGGBB colour: ${v}`);
  return v;
}

function luminance(colour: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((s) => (s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('Fix 151: colour tokens', () => {
  it('the two dark blocks hold exactly the same tokens and values', () => {
    expect(darkAttr.size).toBeGreaterThan(20);
    expect([...darkMedia.entries()].sort()).toEqual([...darkAttr.entries()].sort());
  });

  const pairs: [string, string][] = [
    ['--color-text-primary', '--color-bg'],
    ['--color-text-primary', '--color-surface'],
    ['--color-text-primary', '--color-bg-secondary'],
    ['--color-text-secondary', '--color-bg'],
    ['--color-text-secondary', '--color-surface'],
  ];
  for (const [name, themeTokens] of [['light', light], ['dark', dark]] as const) {
    for (const [text, bg] of pairs) {
      it(`${name}: ${text} on ${bg} is at least 4.5:1`, () => {
        expect(contrast(hex(themeTokens, text), hex(themeTokens, bg))).toBeGreaterThanOrEqual(4.5);
      });
    }

    it(`${name}: the page is not pure white or pure black`, () => {
      expect(['#FFFFFF', '#000000']).not.toContain(hex(themeTokens, '--color-bg').toUpperCase());
    });

    it(`${name}: the brand orange is unchanged`, () => {
      expect(hex(themeTokens, '--color-primary').toUpperCase()).toBe('#FF7A45');
      expect(hex(themeTokens, '--color-accent').toUpperCase()).toBe('#FF7A45');
    });
  }
});
