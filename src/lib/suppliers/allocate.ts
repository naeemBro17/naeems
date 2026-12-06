/**
 * Batch 77: what is owed to a supplier and which lots each payment paid.
 * Plain functions, no database calls, so the unit tests check every rule.
 *
 * One source of truth: owed = what the lots still owe (+ what was owed on
 * the start date) − the supplier's payments. Per-lot "paid" is never
 * stored: the payments are poured into the lots OLDEST FIRST (lot date,
 * then lot number) every time, so editing a lot price or deleting a
 * payment can never leave a stale number behind. Paying more than owed
 * leaves a credit that the next lot uses on its own.
 *
 * Every sum runs in whole paisa so ৳1,250.50 never picks up float dust.
 */

export interface DueLot {
  id: string;
  code: string;
  lot_date: string;
  /** What the lot still owes before any supplier payment (money_lot_owed). */
  due: number;
}

export interface PaymentIn {
  id: string;
  amount: number;
  paid_on: string;
  created_at: string;
}

/** One lot (or the start-date balance) after the payments. */
export interface LotState {
  /** null = what was owed on the start date (always first). */
  id: string | null;
  code: string;
  lot_date: string;
  due: number;
  paid: number;
  left: number;
}

/** Part of one payment that went to one lot. */
export interface LotShare {
  id: string | null;
  code: string;
  amount: number;
  /** The lot's total due, and what is left on it once this share is in. */
  due: number;
  paidAfter: number;
  leftAfter: number;
}

export interface Allocation {
  lots: LotState[];
  /** Payment id → the lots it paid, oldest first. */
  shares: Map<string, LotShare[]>;
  /** Owed now; below 0 is a credit with the supplier. */
  owed: number;
  /** Money paid beyond every lot (shown as "Credit ৳X"). */
  credit: number;
}

export const OPENING_CODE = 'Owed on start date';

const toPaisa = (amount: number): number => Math.round(amount * 100);
const toTaka = (paisa: number): number => paisa / 100;

/** "L-012" → 12 (so L-100 sorts after L-99); no number sorts last. */
function lotNumber(code: string): number {
  const match = /(\d+)\s*$/.exec(code);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/** Oldest first: lot date, then lot number, then the code itself. */
export function sortLotsOldestFirst<T extends { lot_date: string; code: string }>(lots: readonly T[]): T[] {
  return [...lots].sort(
    (a, b) => a.lot_date.localeCompare(b.lot_date) || lotNumber(a.code) - lotNumber(b.code) || a.code.localeCompare(b.code)
  );
}

/** Payments in the order they were made (date, then when they were typed). */
export function sortPayments<T extends PaymentIn>(payments: readonly T[]): T[] {
  return [...payments].sort(
    (a, b) => a.paid_on.localeCompare(b.paid_on) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}

/**
 * Pours the payments into the lots oldest first. A lot with a negative due
 * (paid more than its total on the lot itself) adds that to the credit
 * before any payment is poured.
 */
export function allocate(opening: number, lots: readonly DueLot[], payments: readonly PaymentIn[]): Allocation {
  interface Bucket {
    id: string | null;
    code: string;
    lot_date: string;
    due: number;
    paid: number;
  }
  const buckets: Bucket[] = [];
  const openingPaisa = toPaisa(opening);
  if (openingPaisa > 0) buckets.push({ id: null, code: OPENING_CODE, lot_date: '', due: openingPaisa, paid: 0 });
  let pool = openingPaisa < 0 ? -openingPaisa : 0;
  for (const lot of sortLotsOldestFirst(lots)) {
    const due = toPaisa(lot.due);
    if (due < 0) pool += -due;
    buckets.push({ id: lot.id, code: lot.code, lot_date: lot.lot_date, due: Math.max(0, due), paid: 0 });
  }

  const pour = (amount: number): { bucket: Bucket; amount: number }[] => {
    let rest = amount;
    const parts: { bucket: Bucket; amount: number }[] = [];
    for (const b of buckets) {
      if (rest <= 0) break;
      const open = b.due - b.paid;
      if (open <= 0) continue;
      const take = Math.min(open, rest);
      b.paid += take;
      rest -= take;
      parts.push({ bucket: b, amount: take });
    }
    pool += rest;
    return parts;
  };

  // Credit already there (from a lot paid beyond its total) goes in first.
  const startPool = pool;
  pool = 0;
  pour(startPool);

  const shares = new Map<string, LotShare[]>();
  let paidTotal = 0;
  for (const p of sortPayments(payments)) {
    const amount = toPaisa(p.amount);
    paidTotal += amount;
    shares.set(
      p.id,
      pour(amount).map(({ bucket, amount: part }) => ({
        id: bucket.id,
        code: bucket.code,
        amount: toTaka(part),
        due: toTaka(bucket.due),
        paidAfter: toTaka(bucket.paid),
        leftAfter: toTaka(bucket.due - bucket.paid),
      }))
    );
  }

  const dueTotal = openingPaisa + lots.reduce((s, l) => s + toPaisa(l.due), 0);
  const owed = dueTotal - paidTotal;
  return {
    lots: buckets.map((b) => ({ id: b.id, code: b.code, lot_date: b.lot_date, due: toTaka(b.due), paid: toTaka(b.paid), left: toTaka(b.due - b.paid) })),
    shares,
    owed: toTaka(owed),
    credit: toTaka(pool),
  };
}

export const NEW_PAYMENT_ID = 'new-payment';

/** What saving a new payment would do (the Review screen). */
export interface PaymentPreview {
  shares: LotShare[];
  owedBefore: number;
  owedAfter: number;
  /** Credit with the supplier after this payment (0 when none). */
  creditAfter: number;
}

export function previewPayment(
  opening: number,
  lots: readonly DueLot[],
  payments: readonly PaymentIn[],
  next: { amount: number; paid_on: string }
): PaymentPreview {
  const before = allocate(opening, lots, payments);
  // Poured in date order exactly as the saved payment will be; on the same
  // date it comes after the payments already saved.
  const after = allocate(opening, lots, [...payments, { id: NEW_PAYMENT_ID, amount: next.amount, paid_on: next.paid_on, created_at: '9999' }]);
  return {
    shares: after.shares.get(NEW_PAYMENT_ID) ?? [],
    owedBefore: before.owed,
    owedAfter: after.owed,
    creditAfter: after.owed < 0 ? -after.owed : 0,
  };
}

/**
 * A typed amount for a supplier payment: digits with at most 2 decimals,
 * above 0. Commas and the taka sign are allowed. Null when not valid.
 */
export function parsePayAmount(raw: string): number | null {
  const clean = raw.replace(/[৳,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) && value > 0 && value <= 1_000_000_000 ? value : null;
}

/** Keeps only what an amount may hold while typing: digits and one dot
 *  with at most 2 digits after it. */
export function cleanAmountInput(raw: string): string {
  const digits = raw.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).replace(/[^\d.]/g, '');
  const dot = digits.indexOf('.');
  if (dot < 0) return digits.slice(0, 13);
  return `${digits.slice(0, dot).slice(0, 13)}.${digits.slice(dot + 1).replace(/\./g, '').slice(0, 2)}`;
}
