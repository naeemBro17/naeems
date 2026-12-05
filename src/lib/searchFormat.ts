/** Fix 74.6: small formatting helpers shared by Universal Search, the
 *  product Sales history tab and the Order page's "From lot" line. */

/** "L-0042" or "L-0042, L-0051". Null when there is nothing to show. */
export function lotCodesLabel(codes: readonly string[] | null | undefined): string | null {
  if (!codes || codes.length === 0) return null;
  return codes.join(', ');
}

/** "28 Nov" or "28 Nov 2026", on Dhaka's calendar. */
export function shortDhakaDate(iso: string, withYear = false): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' as const } : {}),
  });
}

/** "42 in stock" / "Out of stock" / "" when stock is not tracked. */
export function stockLabel(stockQuantity: number | null): string {
  if (stockQuantity === null) return '';
  if (stockQuantity <= 0) return 'Out of stock';
  return `${stockQuantity} in stock`;
}
