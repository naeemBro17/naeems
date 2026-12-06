import { allocate, type Allocation } from './allocate';
import { SUPPLIER_COUNTRIES, type SupplierCountry, type SupplierRow, type SuppliersData } from './types';

/** Batch 77: plain helpers for the Suppliers screens (no database calls). */

const ALIASES: Record<SupplierCountry, readonly string[]> = {
  Australia: ['au', 'aus', 'australia'],
  USA: ['us', 'usa', 'united states', 'united states of america', 'america'],
  Canada: ['ca', 'canada'],
  Korea: ['kr', 'korea', 'south korea', 'republic of korea'],
  Japan: ['jp', 'japan'],
  India: ['in', 'india'],
  UK: ['uk', 'gb', 'great britain', 'united kingdom', 'england', 'britain'],
  Bangladesh: ['bd', 'bangladesh'],
};

/** The chip for a saved country ("United States" → USA), or null when it
 *  is empty or not in the list (the supplier then shows "Set country"). */
export function supplierCountry(saved: string): SupplierCountry | null {
  const key = saved.trim().toLowerCase();
  if (!key) return null;
  return SUPPLIER_COUNTRIES.find((c) => ALIASES[c].includes(key)) ?? null;
}

export interface SupplierSummary {
  row: SupplierRow;
  country: SupplierCountry | null;
  alloc: Allocation;
  owed: number;
  /** Lots (and the start-date balance) with something left to pay. */
  unpaid: number;
}

export function summarise(row: SupplierRow): SupplierSummary {
  const alloc = allocate(row.opening, row.lots, row.payments);
  return {
    row,
    country: supplierCountry(row.country),
    alloc,
    owed: alloc.owed,
    unpaid: alloc.lots.filter((l) => l.left > 0).length,
  };
}

/** "2 lots unpaid", "1 lot unpaid", "Credit ৳500" is shown by the caller,
 *  "All paid" when nothing is left. */
export function unpaidText(s: SupplierSummary): string {
  if (s.unpaid === 0) return 'All paid';
  return `${s.unpaid} ${s.unpaid === 1 ? 'lot' : 'lots'} unpaid`;
}

/** Total owed to suppliers: every supplier (a credit counts against it)
 *  plus lots with no supplier picked. Equals Money's "To give" suppliers
 *  figure (money_to_give_rows). */
export function totalOwed(data: SuppliersData): number {
  const paisa = data.suppliers.reduce((sum, row) => sum + Math.round(summarise(row).owed * 100), 0) + Math.round(data.unlinked.owed * 100);
  return paisa / 100;
}

/** "6 Dec 2026" from 2026-12-06. */
export function shortDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(match[3])} ${months[Number(match[2]) - 1]} ${match[1]}`;
}

/** "L-003 paid, L-004 ৳2,000" — which lots one payment paid. */
export function sharesText(shares: readonly { code: string; amount: number; leftAfter: number }[], money: (n: number) => string): string {
  return shares.map((s) => (s.leftAfter <= 0 ? `${s.code} paid` : `${s.code} ${money(s.amount)}`)).join(', ');
}
