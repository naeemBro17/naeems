/* Fix 150: the preview of how one customer payment is spread over their
   due orders. The database (customer_receive_payment) does the real work
   with the same rule; if the two ever disagree, the saved result wins.
   Money is counted in whole paisa here so nothing drifts by 0.01. */

import { moneyText } from './money/format';

export interface DueOrder {
  id: string;
  order_number: string;
  created_at: string;
  due: number;
  /** An old Kaarbar order (SS): paid like any order, never holds the extra for the wallet. */
  kaarbar: boolean;
}

export interface SpreadLine {
  id: string;
  amount: number;
}

export interface SpreadPlan {
  lines: SpreadLine[];
  /** Above everything due: goes to the customer's wallet. */
  toWallet: number;
  /** What the due orders take. */
  used: number;
}

const toPaisa = (n: number): number => Math.round(n * 100);
const fromPaisa = (p: number): number => p / 100;

/** The due orders, oldest first (the database's order: created_at, then order number). */
export function dueOrdersOldestFirst<T extends DueOrder>(orders: readonly T[]): T[] {
  return orders
    .filter((o) => toPaisa(o.due) > 0)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.order_number.localeCompare(b.order_number));
}

/** Oldest due order first until the amount is used; the rest is for the wallet. */
export function planPaymentSpread(dues: readonly DueOrder[], amount: number): SpreadPlan {
  let left = Math.max(toPaisa(amount), 0);
  const lines: SpreadLine[] = [];
  let used = 0;
  for (const o of dueOrdersOldestFirst(dues)) {
    if (left <= 0) break;
    const take = Math.min(left, toPaisa(o.due));
    lines.push({ id: o.id, amount: fromPaisa(take) });
    left -= take;
    used += take;
  }
  return { lines, toWallet: fromPaisa(left), used: fromPaisa(used) };
}

/** "Choose orders": the sum of the picked amounts, to the paisa. */
export function sumChosen(lines: readonly SpreadLine[]): number {
  return fromPaisa(lines.reduce((sum, l) => sum + toPaisa(l.amount), 0));
}

/** What is wrong with a "choose orders" pick, or null when it can be saved. */
export function chosenProblem(dues: readonly DueOrder[], lines: readonly SpreadLine[]): string | null {
  if (lines.length === 0) return 'Pick at least one order.';
  for (const line of lines) {
    const order = dues.find((o) => o.id === line.id);
    if (!order) return 'One of the chosen orders is not due.';
    if (toPaisa(line.amount) <= 0) return `Type an amount for order #${order.order_number}.`;
    if (toPaisa(line.amount) > toPaisa(order.due)) return `Order #${order.order_number} has only ${moneyText(order.due)} due.`;
  }
  return null;
}
