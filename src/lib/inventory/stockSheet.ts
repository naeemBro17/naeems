import type { StockUnit } from './types';
import type { StockSheetGroup, StockSheetRow } from './stockSheetPdf';

/** How Naeem wants the sheet ordered when he prints it. */
export type StockSheetMode = 'az' | 'category' | 'brand';

/** Product id -> category name, product id -> brand name (both from the product list the admin already holds). */
export interface StockSheetLabels {
  category: ReadonlyMap<string, string>;
  brand: ReadonlyMap<string, string>;
}

export const NO_CATEGORY = 'Other';
export const NO_BRAND = 'No brand';

/**
 * The number the shop shows for this product / option: whole packs.
 * null = the shop has no number and no lots (only "in stock" or not).
 */
export function stockQty(unit: StockUnit): number | null {
  if (unit.site_stock !== null) return unit.site_stock;
  if (unit.lot_rows > 0) return Math.floor(unit.lot_pieces_left / unit.pack_size);
  return null;
}

const compare = (a: string, b: string): number => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });

const byName = (a: StockSheetRow, b: StockSheetRow): number => {
  const first = compare(a.name, b.name);
  return first !== 0 ? first : compare(a.option ?? '', b.option ?? '');
};

/**
 * Everything in stock. 'az': one plain list A to Z by name then option.
 * 'category' / 'brand': one titled group per category / brand (A to Z, the
 * "Other" / "No brand" group last), each group A to Z. Items with nothing
 * in stock are left out unless includeZero is on; then active items with 0
 * are listed too. A hidden (not active) product that still has stock is
 * always listed: it is on the shelf.
 */
export function buildStockSheetGroups(
  units: readonly StockUnit[],
  includeZero: boolean,
  mode: StockSheetMode,
  labels: StockSheetLabels
): StockSheetGroup[] {
  const byTitle = new Map<string | null, StockSheetRow[]>();
  for (const unit of units) {
    const qty = stockQty(unit);
    const inStock = qty === null ? unit.in_stock : qty > 0;
    if (!inStock && !(includeZero && unit.is_active)) continue;
    const row: StockSheetRow = {
      name: unit.product_name,
      option: unit.option_label,
      qty,
      sub: unit.pack_size > 1 && unit.lot_pieces_left > 0 ? `${unit.lot_pieces_left} ${unit.stock_unit}` : null,
    };
    const title =
      mode === 'az'
        ? null
        : mode === 'category'
          ? labels.category.get(unit.product_id)?.trim() || NO_CATEGORY
          : labels.brand.get(unit.product_id)?.trim() || NO_BRAND;
    const list = byTitle.get(title);
    if (list) list.push(row);
    else byTitle.set(title, [row]);
  }
  const groups: StockSheetGroup[] = [...byTitle.entries()].map(([title, rows]) => ({ title, rows: [...rows].sort(byName) }));
  groups.sort((a, b) => {
    const last = (t: string | null): boolean => t === NO_CATEGORY || t === NO_BRAND;
    if (last(a.title) !== last(b.title)) return last(a.title) ? 1 : -1;
    return compare(a.title ?? '', b.title ?? '');
  });
  return groups;
}

/** "28 Dec 2026, 9:40 PM" in Dhaka time. */
export function stockSheetStamp(now: Date = new Date()): string {
  const date = now.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
  const time = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Dhaka', hour: 'numeric', minute: '2-digit' });
  return `${date}, ${time}`;
}
