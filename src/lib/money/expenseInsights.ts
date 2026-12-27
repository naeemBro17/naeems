import { addDays } from './advance';

/** One line of the Expenses page (an expense, or products taken for own use). */
export interface ExpenseEntry {
  key: string;
  /** The money entry to open; null = no money entry (owner use). */
  movementId: string | null;
  date: string;
  category: string;
  name: string;
  amount: number;
  sub: string;
  hasBill: boolean;
}

export interface CategoryTotal {
  category: string;
  name: string;
  amount: number;
  percent: number;
}

export interface CutTip {
  category: string;
  name: string;
  amount: number;
  text: string;
}

export const sumOf = (list: readonly { amount: number }[]): number => Math.round(list.reduce((s, e) => s + e.amount, 0) * 100) / 100;

export const inMonth = (list: readonly ExpenseEntry[], month: string): ExpenseEntry[] => list.filter((e) => e.date.slice(0, 7) === month);

/** "2026-12" plus n months. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

export function categoryTotals(list: readonly ExpenseEntry[]): CategoryTotal[] {
  const total = sumOf(list);
  const map = new Map<string, CategoryTotal>();
  for (const e of list) {
    const row = map.get(e.category) ?? { category: e.category, name: e.name, amount: 0, percent: 0 };
    row.amount = Math.round((row.amount + e.amount) * 100) / 100;
    map.set(e.category, row);
  }
  return [...map.values()]
    .map((c) => ({ ...c, percent: total > 0 ? Math.round((c.amount / total) * 100) : 0 }))
    .sort((a, b) => b.amount - a.amount);
}

/**
 * The month beside the one before it, fairly: this month so far against the
 * same days of last month; a past month whole. Null for a month ahead.
 */
export function fairPair(list: readonly ExpenseEntry[], month: string, today: string): { now: ExpenseEntry[]; before: ExpenseEntry[]; sameDays: boolean } | null {
  const current = today.slice(0, 7);
  if (month > current) return null;
  const sameDays = month === current;
  const day = today.slice(8, 10);
  const upTo = (e: ExpenseEntry) => !sameDays || e.date.slice(8, 10) <= day;
  return { now: inMonth(list, month).filter(upTo), before: inMonth(list, shiftMonth(month, -1)).filter(upTo), sameDays };
}

function dayGap(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** Pay, rent and own use are never suggested as cuts. */
const NEVER_CUT = /^(salar|bonus|rent\b|owner use)/i;

/**
 * "Where you can cut": plain rules on the saved entries, nothing guessed.
 * At most three, biggest first. A category gets one line: repeated in the
 * month, or clearly more than before (৳500 and 25%), or new this month.
 */
export function cutTips(list: readonly ExpenseEntry[], month: string, today: string, money: (n: number) => string, prevName: string): CutTip[] {
  const pair = fairPair(list, month, today);
  const rows = pair ? pair.now : inMonth(list, month);
  const from = `${shiftMonth(month, -3)}-01`;
  const older = list.filter((e) => e.date >= from && e.date.slice(0, 7) < month);
  const tips: CutTip[] = [];
  for (const c of categoryTotals(rows)) {
    if (NEVER_CUT.test(c.name)) continue;
    const mine = rows.filter((e) => e.category === c.category).map((e) => e.date).sort();
    const days = Math.max(1, dayGap(mine[0], mine[mine.length - 1]));
    const daysText = days === 1 ? '1 day' : `${days} days`;
    const before = pair ? sumOf(pair.before.filter((e) => e.category === c.category)) : 0;
    const more = Math.round((c.amount - before) * 100) / 100;
    const isUp = before > 0 && more >= 500 && more >= before * 0.25;
    const upText = isUp ? `${money(more)} more than ${pair?.sameDays ? `the same days of ${prevName}` : prevName}.` : '';
    let text = '';
    if (/subscription/i.test(c.name) && mine.length >= 2) text = `${mine.length} bills in ${daysText}. ${upText} Do you need them all?`;
    else if (mine.length >= 3) text = `Paid ${mine.length} times in ${daysText}. ${upText} One bigger buy may cost less.`;
    else if (isUp) text = `${upText} Check what changed.`;
    else if (older.length > 0 && c.amount >= 1000 && !older.some((e) => e.category === c.category)) text = 'New this month. Keep it only if it helps sales.';
    if (text) tips.push({ category: c.category, name: c.name, amount: c.amount, text: text.replace(/\s+/g, ' ').trim() });
  }
  return tips.slice(0, 3);
}

/** The bars: the year's 12 months, then next year's months that already have an entry. */
export function yearBars(list: readonly ExpenseEntry[], year: string, today: string): { month: string; amount: number }[] {
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  if (year === today.slice(0, 4)) {
    const last = addDays(today, 60).slice(0, 7);
    for (let m = `${Number(year) + 1}-01`; m <= last; m = shiftMonth(m, 1)) if (inMonth(list, m).length > 0) months.push(m);
  }
  return months.map((month) => ({ month, amount: sumOf(inMonth(list, month)) }));
}
