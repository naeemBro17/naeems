// Fix 72.8: merge two products into one (the Kaarbar import made a hidden
// ৳0 copy of some products). The database does the merge in one go:
// admin_merge_products() and admin_merge_products_preview() in
// supabase/migration-066-fix72-8.sql.
import { supabase } from './supabase';
import { productImages } from './productImages';
import type { ProductListItem, ProductVariant } from '../types';

/** "no option" on either side of the option list. */
export const NO_OPTION = 'none';

/** "CeraVe  PM Lotion, 89ml" and "cerave pm lotion 89 ml" differ;
 *  "Cerave PM Lotion 89ml" and " cerave pm-lotion  89ml" are the same. */
export function duplicateNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

type MergeSide = ProductListItem;

/** A copy that looks like the Kaarbar one: no photo, or ৳0. */
export function looksLikeCopy(p: MergeSide): boolean {
  return productImages(p).length === 0 || Number(p.retail_price) <= 0;
}

/** Higher = more likely the real shop product (kept). */
function keepScore(p: MergeSide): number {
  return (productImages(p).length > 0 ? 4 : 0) + (Number(p.retail_price) > 0 ? 2 : 0) + (p.is_active ? 1 : 0);
}

export interface DuplicateGroup<P extends MergeSide> {
  key: string;
  /** The product to keep (photo and price first). */
  target: P;
  /** The others, each one a "Merge" into target. */
  sources: P[];
}

/** Products whose names match after lower-casing, trimming and folding
 *  spaces and punctuation; groups in name order. */
export function findDuplicateGroups<P extends MergeSide>(products: readonly P[]): DuplicateGroup<P>[] {
  const byKey = new Map<string, P[]>();
  for (const p of products) {
    const key = duplicateNameKey(p.name);
    if (key === '') continue;
    const list = byKey.get(key);
    if (list) list.push(p);
    else byKey.set(key, [p]);
  }
  const groups: DuplicateGroup<P>[] = [];
  for (const [key, list] of byKey) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => keepScore(b) - keepScore(a) || a.created_at.localeCompare(b.created_at));
    groups.push({ key, target: sorted[0], sources: sorted.slice(1) });
  }
  return groups.sort((a, b) => a.key.localeCompare(b.key));
}

export interface MergeCounts {
  order_lines: number;
  old_sales: number;
  lots: number;
  stock: number;
  wishlist: number;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "This moves 3 order lines, 5 old sales, 1 lot, 0 stock, 2 wishlist
 *  saves to <target>. <source> will be deleted." */
export function mergePreviewLine(counts: MergeCounts, sourceName: string, targetName: string): string {
  return (
    `This moves ${plural(counts.order_lines, 'order line', 'order lines')}, ${plural(counts.old_sales, 'old sale', 'old sales')}, ` +
    `${plural(counts.lots, 'lot', 'lots')}, ${counts.stock} stock, ${plural(counts.wishlist, 'wishlist save', 'wishlist saves')} ` +
    `to ${targetName}. ${sourceName} will be deleted.`
  );
}

type OptionSide = Pick<ProductVariant, 'id' | 'region' | 'size'>;

/** The target option each source option most likely is (same size and
 *  region, else same size); unset when nothing fits. */
export function guessOptionMap(sourceOptions: readonly OptionSide[], targetOptions: readonly OptionSide[]): Record<string, string> {
  // "30 ml" and "30ml" are the same size.
  const norm = (v: string | null | undefined) => duplicateNameKey(v ?? '').replace(/ /g, '');
  const out: Record<string, string> = {};
  for (const s of sourceOptions) {
    const exact = targetOptions.find((t) => norm(t.size) === norm(s.size) && norm(t.region) === norm(s.region));
    const bySize = targetOptions.find((t) => norm(t.size) === norm(s.size) && norm(s.size) !== '');
    const pick = exact ?? bySize ?? (targetOptions.length === 1 ? targetOptions[0] : undefined);
    if (pick) out[s.id] = pick.id;
  }
  return out;
}

/** The map the database gets, or null while a needed pick is missing. */
export function optionMapFor(
  sourceOptions: readonly OptionSide[],
  targetOptions: readonly OptionSide[],
  picks: Readonly<Record<string, string>>
): Record<string, string> | null {
  const map: Record<string, string> = {};
  if (sourceOptions.length === 0) {
    if (targetOptions.length === 0) return map;
    const pick = picks[NO_OPTION];
    if (!pick || !targetOptions.some((t) => t.id === pick)) return null;
    map[NO_OPTION] = pick;
    return map;
  }
  for (const s of sourceOptions) {
    if (targetOptions.length === 0) {
      map[s.id] = NO_OPTION;
      continue;
    }
    const pick = picks[s.id];
    if (!pick || !targetOptions.some((t) => t.id === pick)) return null;
    map[s.id] = pick;
  }
  return map;
}

/** Has Naeem run migration-066? (Asks the preview with two empty ids: an
 *  answer, even an empty one, means the function is there.) */
export async function mergeIsReady(): Promise<boolean> {
  const empty = '00000000-0000-0000-0000-000000000000';
  const { error } = await supabase.rpc('admin_merge_products_preview', { p_source: empty, p_target: empty });
  return error === null;
}

export async function fetchMergePreview(sourceId: string, targetId: string): Promise<{ counts: MergeCounts | null; error: string | null }> {
  const { data, error } = await supabase.rpc('admin_merge_products_preview', { p_source: sourceId, p_target: targetId });
  if (error) return { counts: null, error: error.message || 'Could not count what would move.' };
  if (data === null || typeof data !== 'object') return { counts: null, error: 'One of the two products no longer exists. Reload the page.' };
  const row = data as Record<string, unknown>;
  const num = (k: string) => Number(row[k] ?? 0) || 0;
  return {
    counts: { order_lines: num('order_lines'), old_sales: num('old_sales'), lots: num('lots'), stock: num('stock'), wishlist: num('wishlist') },
    error: null,
  };
}

/** Fix 93: one "sold without stock" line the merge filled from a lot. */
export interface MergeFilledLine {
  order_number: string;
  units: number;
  lot: string | null;
}

/** Fix 93: what a merge moved, as the database answers it. */
export interface MergeResult {
  order_lines: number;
  lot_lines: number;
  old_sales: number;
  wishlist: number;
  photos: number;
  units_filled: number;
  filled: MergeFilledLine[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The merge's answer; a missing number is 0 (before migration-087 the
 *  database sends no photos or filled lines). */
export function readMergeResult(data: unknown): MergeResult {
  const row = asRecord(data);
  const moved = asRecord(row.moved);
  const num = (v: unknown) => Number(v ?? 0) || 0;
  const filled = Array.isArray(row.filled) ? row.filled : [];
  return {
    order_lines: num(moved.order_items),
    lot_lines: num(moved.lot_items),
    old_sales: num(moved.old_sales),
    wishlist: num(moved.wishlist_items),
    photos: num(moved.photos),
    units_filled: num(moved.shortfall_units_filled),
    filled: filled.map((f) => {
      const line = asRecord(f);
      return {
        order_number: String(line.order_number ?? ''),
        units: num(line.units),
        lot: typeof line.lot === 'string' && line.lot !== '' ? line.lot : null,
      };
    }),
  };
}

/** Fix 93: the summary shown after a merge, one line each. */
export function mergeSummaryLines(result: MergeResult): string[] {
  const lines = [
    `Moved ${plural(result.order_lines, 'order line', 'order lines')}, ${plural(result.lot_lines, 'lot line', 'lot lines')}, ` +
      `${plural(result.old_sales, 'old sale', 'old sales')}, ${plural(result.wishlist, 'wishlist save', 'wishlist saves')}.`,
    result.photos > 0 ? `Added ${plural(result.photos, 'photo', 'photos')}.` : 'No photos to add.',
  ];
  for (const f of result.filled) {
    lines.push(
      `${f.order_number}: ${plural(f.units, 'unit', 'units')} sold without stock, now taken from ${f.lot ?? 'a lot'}.`
    );
  }
  return lines;
}

export async function mergeProducts(
  sourceId: string,
  targetId: string,
  optionMap: Record<string, string>
): Promise<{ result: MergeResult | null; error: string | null }> {
  const { data, error } = await supabase.rpc('admin_merge_products', { p_source: sourceId, p_target: targetId, p_option_map: optionMap });
  if (error) return { result: null, error: error.message || 'Could not merge the products.' };
  return { result: readMergeResult(data), error: null };
}
