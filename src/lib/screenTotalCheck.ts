// Fix 91: the safety net after admin "New order". The total the screen
// showed is remembered for the new order (this browser tab only), and the
// admin order page warns when the saved total is different.

const KEY_PREFIX = 'naeems.screenTotal.';

/** Kept in memory too, for a tab where sessionStorage is blocked. */
const inMemory = new Map<string, number>();

export function rememberScreenTotal(orderId: string, total: number): void {
  inMemory.set(orderId, total);
  try {
    window.sessionStorage.setItem(KEY_PREFIX + orderId, String(total));
  } catch {
    // Private mode or blocked storage: the in-memory copy is enough.
  }
}

export function screenTotalFor(orderId: string): number | null {
  const kept = inMemory.get(orderId);
  if (kept !== undefined) return kept;
  try {
    const raw = window.sessionStorage.getItem(KEY_PREFIX + orderId);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** The warning text, or null when the two totals agree (to the paisa). */
export function screenTotalWarning(
  savedTotal: number,
  screenTotal: number | null,
  formatMoney: (amount: number) => string
): string | null {
  if (screenTotal === null) return null;
  if (Math.abs(savedTotal - screenTotal) < 0.005) return null;
  return `Saved total ${formatMoney(savedTotal)} differs from the screen total ${formatMoney(screenTotal)}. Check the prices before sending the receipt.`;
}
