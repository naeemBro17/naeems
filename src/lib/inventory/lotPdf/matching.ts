import type { StockUnit } from '../types';

/**
 * Fix 153: which shop products an invoice line most likely is. The
 * supplier's names are close to the shop's, never the same ("Cerave
 * hydrating facial cleanser for normal to dry skin 87ml" / "CeraVe
 * Hydrating Cleanser · 87 ml"), so this only SUGGESTS: Naeem picks.
 *
 * - Words are compared without case or punctuation; a size glued to its
 *   number is split ("87ml" → "87 ml"); a few filler words are dropped.
 * - A rare word (a brand, "retinal") counts more than a common one
 *   ("cream", "serum"); a one-letter typo is allowed in words of 5+ letters.
 * - The same size is a strong plus; a different size pushes the unit far
 *   down (a 236 ml bottle never ranks above the 87 ml one).
 */

const FILLER = new Set(['for', 'to', 'and', 'the', 'with', 'of']);
const UNIT_WORDS: Record<string, string> = { ml: 'ml', g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', oz: 'oz' };

export interface NormalName {
  words: string[];
  /** "87 ml", "15 g" … */
  sizes: string[];
}

export function normaliseName(name: string): NormalName {
  const text = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/(\d)\s*([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9.]+/g, ' ')
    // A dot stays only inside a number ("3.4 oz"); "Dr." → "dr".
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ');
  const tokens = text.split(/\s+/).filter((t) => t !== '');
  const words: string[] = [];
  const sizes: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const unit = UNIT_WORDS[tokens[i + 1] ?? ''];
    if (/^\d+(\.\d+)?$/.test(t) && unit) {
      sizes.push(`${Number(t)} ${unit}`);
      i++;
      continue;
    }
    if (FILLER.has(t)) continue;
    words.push(UNIT_WORDS[t] ?? t);
  }
  return { words, sizes };
}

/** The key an invoice line is remembered by: its words and size. */
export function aliasKey(lineName: string): string {
  const n = normaliseName(lineName);
  return [...n.words, ...n.sizes].join(' ');
}

/** A supplier's name, lower case, trimmed, spaces collapsed. */
export function supplierKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Equal, or one letter different / added / missing (words of 5+ letters). */
function closeWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export function unitLabel(unit: Pick<StockUnit, 'product_name' | 'option_label'>): string {
  return unit.option_label ? `${unit.product_name} · ${unit.option_label}` : unit.product_name;
}

export interface Suggestion {
  unit: StockUnit;
  score: number;
  /** Naeem matched this invoice line to this unit before. */
  remembered: boolean;
}

/** What was remembered for one invoice line (lot_pdf_aliases). */
export interface RememberedMatch {
  productId: string;
  variantId: string | null;
}

const SIZE_SAME = 0.6;
const SIZE_OTHER = -2;
export const MAX_SUGGESTIONS = 5;

/**
 * The best units for one invoice line, best first (at most 5). A unit
 * remembered for this line comes first.
 */
export function suggestUnits(
  lineName: string,
  units: readonly StockUnit[],
  remembered: ReadonlyMap<string, RememberedMatch> = new Map()
): Suggestion[] {
  const line = normaliseName(lineName);
  const names = units.map((u) => normaliseName(unitLabel(u)));
  // How many units have each word: the fewer, the more the word says.
  const df = new Map<string, number>();
  for (const n of names) for (const w of new Set(n.words)) df.set(w, (df.get(w) ?? 0) + 1);
  const weight = (w: string) => Math.log(1 + units.length / (df.get(w) ?? 0.5));

  const lineWords = [...new Set(line.words)];
  const lineTotal = lineWords.reduce((s, w) => s + weight(w), 0);
  const hit = remembered.get(aliasKey(lineName));

  const scored: Suggestion[] = [];
  units.forEach((unit, index) => {
    const isRemembered = !!hit && hit.productId === unit.product_id && hit.variantId === unit.variant_id;
    const n = names[index];
    const unitWords = [...new Set(n.words)];
    let matched = 0;
    for (const w of lineWords) {
      const found = unitWords.find((u) => closeWord(w, u));
      if (found) matched += Math.max(weight(w), weight(found));
    }
    const unitTotal = unitWords.reduce((s, w) => s + weight(w), 0);
    if (matched === 0 && !isRemembered) return;
    let score = lineTotal > 0 ? 0.7 * (matched / lineTotal) + 0.3 * (unitTotal > 0 ? Math.min(1, matched / unitTotal) : 0) : 0;
    if (line.sizes.length > 0 && n.sizes.length > 0) score += line.sizes.some((s) => n.sizes.includes(s)) ? SIZE_SAME : SIZE_OTHER;
    scored.push({ unit, score: isRemembered ? Number.POSITIVE_INFINITY : score, remembered: isRemembered });
  });
  return scored
    .sort((a, b) => b.score - a.score || unitLabel(a.unit).localeCompare(unitLabel(b.unit)))
    .slice(0, MAX_SUGGESTIONS);
}
