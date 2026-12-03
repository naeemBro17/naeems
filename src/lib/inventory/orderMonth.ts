import { monthLabel } from '../reports/monthProfit';

/**
 * Batch 73: the grey line on an order's Profit card —
 * "Created 30 Nov 2026 · Delivered 2 Dec · Counted in November".
 * Dates are Bangladesh dates. The year is left out of "Delivered" and
 * "Counted in" when it is the current year.
 */

function dhakaParts(iso: string): { day: string; month: string; year: string } {
  const parts = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { day: get('day'), month: get('month'), year: get('year') };
}

export function countedMonthText(month: string, today: string): string {
  const name = monthLabel(month);
  return month.slice(0, 4) === today.slice(0, 4) ? name.split(' ')[0] : name;
}

export function orderMonthLine(createdAt: string, deliveredAt: string | null, countedMonth: string, today: string): string {
  const c = dhakaParts(createdAt);
  const bits = [`Created ${c.day} ${c.month} ${c.year}`];
  if (deliveredAt) {
    const d = dhakaParts(deliveredAt);
    bits.push(`Delivered ${d.day} ${d.month}${d.year === today.slice(0, 4) ? '' : ` ${d.year}`}`);
  }
  bits.push(`Counted in ${countedMonthText(countedMonth, today)}`);
  return bits.join(' · ');
}

/** "Not final: 1 item has no buying price, Steadfast has not sent final numbers". */
export function notFinalText(itemsMissing: number, courierFinal: boolean): string | null {
  const reasons: string[] = [];
  if (itemsMissing > 0) reasons.push(itemsMissing === 1 ? '1 item has no buying price' : `${itemsMissing} items have no buying price`);
  if (!courierFinal) reasons.push('Steadfast has not sent final numbers');
  return reasons.length === 0 ? null : `Not final: ${reasons.join(', ')}`;
}
