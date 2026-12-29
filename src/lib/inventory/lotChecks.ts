import type { LotSummary } from './types';

export interface DraftUnits {
  /** "<productId>:<variantId or empty>" */
  key: string;
  units: number;
}

export interface LotLike {
  lot: LotSummary;
  same: number;
  of: number;
}

const plain = (text: string): string => text.trim().toLowerCase();

/** "BKB-10482", "bkb 10482" and "BKB10482" are the same receipt. */
export function receiptKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const dayNumber = (date: string): number => Math.round(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000);

/** Another lot with this receipt number: same supplier, or a number long
 *  enough (5 or more) not to repeat between suppliers by chance. */
export function lotWithReceipt(
  receiptNo: string,
  supplier: string,
  lots: readonly LotSummary[],
  receiptNos: ReadonlyMap<string, string>,
  ownId: string | null
): LotSummary | null {
  const key = receiptKey(receiptNo);
  if (key === '') return null;
  return (
    lots.find(
      (lot) =>
        lot.id !== ownId &&
        receiptKey(receiptNos.get(lot.id) ?? '') === key &&
        (plain(lot.supplier) === plain(supplier) || key.length >= 5)
    ) ?? null
  );
}

/** A lot that looks like the same bill entered twice: same supplier, dates
 *  within 7 days, and at least half of the rows of both lots have the same
 *  product and the same number of units. */
export function similarLot(
  supplier: string,
  lotDate: string,
  rows: readonly DraftUnits[],
  lots: readonly LotSummary[],
  ownId: string | null
): LotLike | null {
  const wanted = plain(supplier);
  if (wanted === '' || rows.length === 0 || lotDate === '') return null;
  const mine = new Map<string, number>();
  for (const r of rows) if (r.units > 0) mine.set(r.key, (mine.get(r.key) ?? 0) + r.units);
  let best: LotLike | null = null;
  for (const lot of lots) {
    if (lot.id === ownId || lot.kind === 'opening' || plain(lot.supplier) !== wanted) continue;
    if (Math.abs(dayNumber(lot.lot_date) - dayNumber(lotDate)) > 7) continue;
    const theirs = new Map<string, number>();
    for (const i of lot.lot_items) {
      const key = `${i.product_id}:${i.variant_id ?? ''}`;
      theirs.set(key, (theirs.get(key) ?? 0) + Number(i.qty));
    }
    let same = 0;
    for (const [key, units] of mine) if (theirs.get(key) === units) same += 1;
    const of = Math.max(mine.size, theirs.size);
    if (same === 0 || same * 2 < of) continue;
    if (best === null || same > best.same) best = { lot, same, of };
  }
  return best;
}

/** Less than half, or more than double, of the last buying price per unit. */
export function priceLooksWrong(unitBdt: number, lastUnitBdt: number | undefined): boolean {
  if (lastUnitBdt === undefined || !(lastUnitBdt > 0) || !(unitBdt > 0)) return false;
  return unitBdt < lastUnitBdt / 2 || unitBdt > lastUnitBdt * 2;
}
