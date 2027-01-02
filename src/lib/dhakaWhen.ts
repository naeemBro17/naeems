import { formatDhakaDateTime } from './orderTracking';

const yearOf = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', year: 'numeric' });

/** Fix 179: "10 Aug 2025, 12:00 PM" for another year, "28 Dec, 12:00 PM" for
 *  this one (Bangladesh time). Orders now reach back more than a year. */
export function dhakaWhen(iso: string, now: Date = new Date()): string {
  const text = formatDhakaDateTime(iso);
  const year = yearOf(new Date(iso));
  return year === yearOf(now) ? text : text.replace(',', ` ${year},`);
}
