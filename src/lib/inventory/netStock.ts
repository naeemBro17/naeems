import { supabase } from '../supabase';
import { fetchPackUnits, packKey, type PackUnit } from './api';
import type { StockUnitWord } from './types';

/**
 * Fix 160: "sold without stock" shown as a minus stock number on the admin
 * screens (Products list, Inventory → Compare stock, the Edit product Stock
 * card). Display only: nothing here is stored. The shop's stock_quantity
 * stays at 0 while units are owed; the minus is worked out on the screen:
 *
 *   net = shop stock (whole packs) × pack size − open owed units
 *
 * Owed units are the units of OPEN stock_shortfalls lines (in stock units:
 * pieces, ml, g, tab), the same units the lots count.
 */

/** Unicode minus (not a hyphen). */
export const MINUS = '−';

/** One product / option's open owed units and how it is counted. */
export interface Owed {
  units: number;
  packSize: number;
  unit: StockUnitWord;
}

/**
 * The net stock in units when it is below 0 and units are owed; null means
 * "show what the screen shows today" (nothing owed, Inventory mode Off,
 * the shop doesn't count this product, or the net is 0 or more).
 */
export function netStock(siteStock: number | null | undefined, owedUnits: number, packSize = 1, inventoryOn = true): number | null {
  if (!inventoryOn) return null;
  if (siteStock === null || siteStock === undefined || !Number.isFinite(siteStock)) return null;
  if (!Number.isFinite(owedUnits) || owedUnits <= 0) return null;
  const pack = Math.max(1, Math.floor(packSize) || 1);
  const net = siteStock * pack - owedUnits;
  return net < 0 ? net : null;
}

const count = (n: number) => n.toLocaleString('en-US');

/** "3", "2 packs", "250 ml": an amount of units, whole packs when it is
 *  whole packs of a pack product. */
function amountText(units: number, unit: StockUnitWord, packSize: number, packWord: (n: number) => string): string {
  const pack = Math.max(1, Math.floor(packSize) || 1);
  if (pack <= 1) return count(units);
  if (units % pack === 0) {
    const packs = units / pack;
    return `${count(packs)} ${packWord(packs)}`;
  }
  return `${count(units)} ${unit}`;
}

const packsWord = (n: number) => (n === 1 ? 'pack' : 'packs');

/** The minus number: "−3" (pieces), "−3 packs", "−250 ml". */
export function minusStockText(netUnits: number, unit: StockUnitWord, packSize: number, packWord: (n: number) => string = packsWord): string {
  return `${MINUS}${amountText(Math.abs(netUnits), unit, packSize, packWord)}`;
}

/** The small line under it: "3 sold without stock", "250 ml sold without stock". */
export function soldWithoutStockText(owedUnits: number, unit: StockUnitWord, packSize: number, packWord: (n: number) => string = packsWord): string {
  return `${amountText(owedUnits, unit, packSize, packWord)} sold without stock`;
}

/** The minus label of one product / option, or null to show today's label. */
export function owedLabel(
  siteStock: number | null | undefined,
  owed: Owed | undefined,
  inventoryOn: boolean,
  packWord: (n: number) => string = packsWord
): { minus: string; note: string } | null {
  if (!owed) return null;
  const net = netStock(siteStock, owed.units, owed.packSize, inventoryOn);
  if (net === null) return null;
  return { minus: minusStockText(net, owed.unit, owed.packSize, packWord), note: soldWithoutStockText(owed.units, owed.unit, owed.packSize, packWord) };
}

export interface OwedRow {
  product_id: string;
  variant_id: string | null;
  units: number;
}

/** Adds up the open owed units per product / option (key: packKey). */
export function owedMap(rows: readonly OwedRow[], packs: ReadonlyMap<string, Pick<PackUnit, 'pack_size' | 'stock_unit'>>): Map<string, Owed> {
  const out = new Map<string, Owed>();
  for (const row of rows) {
    const units = Number(row.units);
    if (!Number.isFinite(units) || units <= 0) continue;
    const key = packKey(row.product_id, row.variant_id);
    const known = out.get(key);
    if (known) {
      known.units += units;
      continue;
    }
    const pack = packs.get(key);
    out.set(key, { units, packSize: Math.max(1, Number(pack?.pack_size) || 1), unit: pack?.stock_unit ?? 'pcs' });
  }
  return out;
}

/**
 * The Products list row: every option of the product together. Stock is
 * the product's own number plus each option's; owed is every option's.
 * Null when options are counted in different pack sizes (no single
 * number fits; the row then shows today's label).
 */
export function productOwedLabel(
  productId: string,
  productStock: number | null | undefined,
  options: readonly { id: string; stock_quantity: number | null }[],
  owed: ReadonlyMap<string, Owed>,
  inventoryOn: boolean
): { minus: string; note: string } | null {
  const lines = [packKey(productId, null), ...options.map((o) => packKey(productId, o.id))]
    .map((key) => owed.get(key))
    .filter((o): o is Owed => o !== undefined);
  if (lines.length === 0) return null;
  const first = lines[0];
  if (lines.some((l) => l.packSize !== first.packSize || l.unit !== first.unit)) return null;
  if (productStock === null || productStock === undefined) return null;
  let stock = productStock;
  for (const o of options) {
    if (o.stock_quantity === null) {
      if (owed.has(packKey(productId, o.id))) return null;
      continue;
    }
    stock += o.stock_quantity;
  }
  const units = lines.reduce((sum, l) => sum + l.units, 0);
  return owedLabel(stock, { units, packSize: first.packSize, unit: first.unit }, inventoryOn);
}

/**
 * One small read of the open "sold without stock" lines (product, option,
 * units; staff with "View profit & costs" only, by the table's own rule).
 * Only when some are open, the pack sizes (inventory_pack_units). Empty on
 * any failure, so the screens look exactly as before.
 */
export async function fetchOwed(): Promise<Map<string, Owed>> {
  try {
    const { data, error } = await supabase.from('stock_shortfalls').select('product_id, variant_id, units').eq('status', 'open');
    if (error || !data || data.length === 0) return new Map();
    return owedMap(data as OwedRow[], await fetchPackUnits());
  } catch {
    return new Map();
  }
}

/**
 * Fix 164: the minus stock in a staff product picker (New order, Edit
 * order, the size picker, the lot form): "−3 pcs", "−2 packs", "−250 ml",
 * or null to keep the picker's own stock text. The same rule as the
 * Products list (owedLabel); a bare number is pieces, like that list.
 */
export function pickerMinusText(siteStock: number | null | undefined, owed: Owed | undefined, inventoryOn: boolean): string | null {
  const label = owedLabel(siteStock, owed, inventoryOn);
  if (!label) return null;
  return /\d$/.test(label.minus) ? `${label.minus} pcs` : label.minus;
}
