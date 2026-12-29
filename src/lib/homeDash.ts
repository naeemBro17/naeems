import { addDays, ALL_TIME_FROM, daysBetween, lastDayOfMonth, weekStart, type DateRange } from './reports/periods';
import type { PnlParts, ProductUnit, ProfitLossReport, SoldProduct } from './reports/types';
import type { MoneyPosition } from './money/types';

/* Batch 75 Part 1: the owner's Home dashboard — plain helpers with no
   database calls, so the unit tests can check every one. Dates are Dhaka
   dates as "YYYY-MM-DD"; both ends of a range are included. */

export type HomePeriod = 'week' | 'month' | 'year' | 'custom';

export interface HomeRanges {
  current: DateRange;
  /** Fix 166: null = nothing to compare with (All time). */
  previous: DateRange | null;
  /** "December 2026", "29 Nov - 5 Dec 2026", "2026". */
  label: string;
  /** "Compared with the same days of November", "Compared with November", … */
  compareText: string;
  /** True for the week / month / year we are in now. */
  isCurrent: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return [y, m, d];
}

/** "29 Nov" */
function dayMonth(date: string): string {
  const [, m, d] = parts(date);
  return `${d} ${SHORT_MONTHS[m - 1]}`;
}

/**
 * The dates the dashboard shows. offset 0 = this week / month / year (up to
 * today), -1 = the one before (whole), and so on. The comparison is always
 * fair: this period so far vs the same days of the one before; a whole past
 * period vs the whole one before it.
 */
export function homeRanges(period: Exclude<HomePeriod, 'custom'>, offset: number, today: string): HomeRanges {
  const isCurrent = offset === 0;
  const [y, m, d] = parts(today);

  if (period === 'week') {
    const start = addDays(weekStart(today), offset * 7);
    const end = addDays(start, 6);
    const prevFrom = addDays(start, -7);
    const prevTo = isCurrent ? addDays(prevFrom, daysBetween(start, today)) : addDays(start, -1);
    return {
      current: { from: start, to: isCurrent ? today : end },
      previous: { from: prevFrom, to: prevTo },
      label: `${dayMonth(start)} - ${dayMonth(end)} ${parts(end)[0]}`,
      compareText: isCurrent ? 'Compared with the same days last week' : 'Compared with the week before',
      isCurrent,
    };
  }

  if (period === 'month') {
    const index = y * 12 + (m - 1) + offset;
    const ty = Math.floor(index / 12);
    const tm = (index % 12) + 1;
    const pIndex = index - 1;
    const py = Math.floor(pIndex / 12);
    const pm = (pIndex % 12) + 1;
    const prevLast = lastDayOfMonth(py, pm);
    return {
      current: {
        from: `${ty}-${pad(tm)}-01`,
        to: isCurrent ? today : `${ty}-${pad(tm)}-${pad(lastDayOfMonth(ty, tm))}`,
      },
      previous: {
        from: `${py}-${pad(pm)}-01`,
        to: `${py}-${pad(pm)}-${pad(isCurrent ? Math.min(d, prevLast) : prevLast)}`,
      },
      label: `${MONTHS[tm - 1]} ${ty}`,
      compareText: isCurrent ? `Compared with the same days of ${MONTHS[pm - 1]}` : `Compared with ${MONTHS[pm - 1]}`,
      isCurrent,
    };
  }

  const ty = y + offset;
  const prevDay = Math.min(d, lastDayOfMonth(ty - 1, m));
  return {
    current: { from: `${ty}-01-01`, to: isCurrent ? today : `${ty}-12-31` },
    previous: { from: `${ty - 1}-01-01`, to: isCurrent ? `${ty - 1}-${pad(m)}-${pad(prevDay)}` : `${ty - 1}-12-31` },
    label: String(ty),
    compareText: isCurrent ? 'Compared with the same days last year' : `Compared with ${ty - 1}`,
    isCurrent,
  };
}

/* ------------------------------------------- Fix 166: Custom and All time */

export interface HomeCustom {
  from: string;
  to: string;
  allTime: boolean;
}

export type HomeQuick = 'all' | 'today' | 'yesterday' | 'last7' | 'last30' | 'last90';

export const HOME_QUICKS: readonly { id: HomeQuick; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 days' },
  { id: 'last30', label: 'Last 30 days' },
  { id: 'last90', label: 'Last 90 days' },
];

export function quickCustom(id: HomeQuick, today: string): HomeCustom {
  if (id === 'all') return { from: ALL_TIME_FROM, to: today, allTime: true };
  if (id === 'yesterday') {
    const day = addDays(today, -1);
    return { from: day, to: day, allTime: false };
  }
  const days = id === 'today' ? 1 : id === 'last7' ? 7 : id === 'last30' ? 30 : 90;
  return { from: addDays(today, 1 - days), to: today, allTime: false };
}

/** Why typed dates can't be used, or null when they are fine. */
export function customProblem(from: string, to: string, today: string): string | null {
  if (from === '' || to === '') return 'Pick both dates.';
  if (from > to) return 'The From date must be before the To date.';
  if (to > today) return 'The To date can’t be after today.';
  if (from < ALL_TIME_FROM) return 'The shop has no sales before 2024.';
  return null;
}

function fullDay(date: string): string {
  return `${dayMonth(date)} ${parts(date)[0]}`;
}

/** Custom dates: compared with the same number of days just before; All
 *  time has nothing before it. */
export function customRanges(c: HomeCustom): HomeRanges {
  const days = daysBetween(c.from, c.to) + 1;
  const before = { from: addDays(c.from, -days), to: addDays(c.from, -1) };
  const previous = c.allTime || before.from < ALL_TIME_FROM ? null : before;
  const sameYear = parts(c.from)[0] === parts(c.to)[0];
  return {
    current: { from: c.from, to: c.to },
    previous,
    label: c.allTime ? 'All time' : c.from === c.to ? fullDay(c.from) : `${sameYear ? dayMonth(c.from) : fullDay(c.from)} - ${fullDay(c.to)}`,
    compareText: previous === null ? '' : days === 1 ? 'Compared with the day before' : `Compared with the ${days} days before`,
    isCurrent: true,
  };
}

/** The ‹ arrow stops before the shop's first day (Reports' "All time"). */
export function canGoBack(period: Exclude<HomePeriod, 'custom'>, offset: number, today: string): boolean {
  return homeRanges(period, offset - 1, today).current.to >= ALL_TIME_FROM;
}

/** Expenses as a % of sales, one decimal; null when there were no sales. */
export function expenseRatio(expenses: number, sales: number): number | null {
  if (Math.round(sales * 100) <= 0) return null;
  return Math.round((expenses / sales) * 1000) / 10;
}

/** "৳17 of every ৳100": expenses per ৳100 of sales, whole taka. */
export function perHundred(expenses: number, sales: number): number | null {
  if (Math.round(sales * 100) <= 0) return null;
  return Math.round((expenses / sales) * 100);
}

export interface MoneyRow {
  key: string;
  name: string;
  amount: number;
}

/** The money the shop has now: each account the Money page lists (not the
 *  Steadfast one, not an archived one at ৳0) and what Steadfast holds. */
export function moneyNowRows(pos: MoneyPosition): { rows: MoneyRow[]; total: number } {
  const rows: MoneyRow[] = pos.accounts
    .filter((a) => a.kind !== 'steadfast' && (!a.archived || a.balance !== 0))
    .map((a) => ({ key: a.account_id, name: a.name, amount: a.balance }));
  rows.push({ key: 'steadfast', name: 'With Steadfast', amount: pos.with_steadfast });
  const paisa = rows.reduce((sum, r) => sum + Math.round(r.amount * 100), 0);
  return { rows, total: paisa / 100 };
}

export interface MonthBar {
  /** "2026-03" */
  month: string;
  short: string;
  sales: number;
  expenses: number;
  yourProfit: number;
  /** A month that has not started yet (drawn empty). */
  future: boolean;
}

/** Twelve months of one year from report_profit_loss (the Money page's
 *  own numbers, month by month). A range inside one month has no
 *  `months`; its `parts` are that month. */
export function monthBars(report: ProfitLossReport | null, year: number, today: string): MonthBar[] {
  const byMonth = new Map<string, PnlParts>();
  if (report) {
    for (const row of report.months) byMonth.set(row.month.slice(0, 7), row);
    if (report.months.length === 0) byMonth.set(report.from.slice(0, 7), report.parts);
  }
  const thisMonth = today.slice(0, 7);
  return SHORT_MONTHS.map((short, i) => {
    const month = `${year}-${pad(i + 1)}`;
    const p = byMonth.get(month);
    return {
      month,
      short,
      sales: p?.sales ?? 0,
      expenses: p?.expenses ?? 0,
      yourProfit: p?.your_profit ?? 0,
      future: month > thisMonth,
    };
  });
}

/** The month with the most sales (null when nothing sold). */
export function bestMonth(bars: readonly MonthBar[]): MonthBar | null {
  let best: MonthBar | null = null;
  for (const b of bars) if (b.sales > 0 && (best === null || b.sales > best.sales)) best = b;
  return best;
}

/** A round top for the chart's scale: 7,300 → 8,000; 71,000 → 80,000. */
export function niceCeil(value: number): number {
  if (value <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(value));
  for (const k of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (k * p >= value) return k * p;
  return 10 * p;
}

/** "৳80k", "৳1.5k", "৳0", "-৳2k" — the chart's axis. */
export function axisMoney(value: number): string {
  const sign = value < 0 ? '-' : '';
  const v = Math.abs(value);
  if (v >= 1000) return `${sign}৳${Math.round((v / 1000) * 10) / 10}k`;
  return `${sign}৳${Math.round(v)}`;
}

/** The year the chart shows for a range: the year its last day is in. */
export function chartYear(range: DateRange): number {
  return parts(range.to)[0];
}

/** The year's own range for the chart: 1 Jan to 31 Dec, or to today. */
export function yearRange(year: number, today: string): DateRange {
  const end = `${year}-12-31`;
  return { from: `${year}-01-01`, to: end < today ? end : today };
}

export interface BestSeller {
  key: string;
  productId: string;
  label: string;
  /** Packs sold (units ÷ pack size), one decimal at most. */
  sold: number;
  sales: number;
  /** Whole packs left in stock, or null when unknown. */
  left: number | null;
}

function packs(units: number, packSize: number): number {
  const size = packSize > 1 ? packSize : 1;
  return Math.round((units / size) * 10) / 10;
}

/** The top sellers of a range from report_products: most sold first, then
 *  the most money. */
export function bestSellers(sold: readonly SoldProduct[], units: readonly ProductUnit[], count = 5): BestSeller[] {
  const left = new Map<string, ProductUnit>();
  for (const u of units) left.set(`${u.product_id}:${u.variant_id ?? ''}`, u);
  return sold
    .filter((s) => !s.old && s.units > 0)
    .map((s) => {
      const key = `${s.product_id}:${s.variant_id ?? ''}`;
      const unit = left.get(key);
      return {
        key,
        productId: s.product_id,
        label: s.label,
        sold: packs(s.units, s.pack_size),
        sales: s.sales,
        left: unit ? Math.floor(unit.units_left / (unit.pack_size > 1 ? unit.pack_size : 1)) : null,
      };
    })
    .sort((a, b) => b.sold - a.sold || b.sales - a.sales)
    .slice(0, count);
}

/** "TR" from "Tasnia Rahman"; "?" when there is no name. */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  return ((words[0][0] ?? '') + (words.length > 1 ? words[words.length - 1][0] ?? '' : '')).toUpperCase();
}

/** "Today, 2:14 PM" / "Yesterday, 9:05 AM" / "Fri 4 Dec" in Dhaka time. */
export function orderWhen(iso: string, now: Date = new Date()): string {
  const when = new Date(iso);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
  const time = when.toLocaleTimeString('en-US', { timeZone: 'Asia/Dhaka', hour: 'numeric', minute: '2-digit' });
  const today = day(now);
  if (day(when) === today) return `Today, ${time}`;
  if (day(when) === addDays(today, -1)) return `Yesterday, ${time}`;
  const weekday = when.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', weekday: 'short' });
  const [, m, d] = parts(day(when));
  return `${weekday} ${d} ${SHORT_MONTHS[m - 1]}`;
}
