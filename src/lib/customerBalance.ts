/** Fix 74.1: how a customer's balance reads (Naeem: owes = red,
 *  money with us = green, nothing = grey). */
export type BalanceTone = 'due' | 'advance' | 'settled';

export interface BalanceView {
  tone: BalanceTone;
  /** The amount shown big (always zero or more). */
  amount: number;
  /** The word under or above the amount. */
  word: 'to receive' | 'in advance' | 'settled';
  /** Wallet money shown as a small extra line while the customer also owes. */
  walletAside: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function balanceView(input: { due: number; credit: number; wallet: number }): BalanceView {
  const due = round2(Math.max(0, input.due));
  const held = round2(Math.max(0, input.credit) + Math.max(0, input.wallet));
  if (due > 0) {
    return { tone: 'due', amount: due, word: 'to receive', walletAside: round2(Math.max(0, input.wallet)) };
  }
  if (held > 0) return { tone: 'advance', amount: held, word: 'in advance', walletAside: 0 };
  return { tone: 'settled', amount: 0, word: 'settled', walletAside: 0 };
}

export interface BalanceOrder {
  id: string;
  created_at: string;
  status: string;
  due: number | null;
}

/** Running balance after each order, like Kaarbar's "Bal": the previous
 *  balance still open plus what is still due on this order and every
 *  older one. Cancelled orders add nothing. Returns order id -> balance. */
export function runningBalances(orders: readonly BalanceOrder[], previousLeft: number): Map<string, number> {
  const oldestFirst = [...orders].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const out = new Map<string, number>();
  let bal = Math.max(0, previousLeft);
  for (const o of oldestFirst) {
    if (o.status !== 'cancelled') bal = round2(bal + Math.max(0, o.due ?? 0));
    out.set(o.id, bal);
  }
  return out;
}

/** Initials for a customer with no photo: first letters of the first two
 *  words; Bangla names keep their first letter. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0])[0] ?? '';
  const second = words.length > 1 ? (Array.from(words[1])[0] ?? '') : '';
  return (first + second).toUpperCase();
}

/** "01712345678" -> "01712-345678" (shown only; stored as it is). */
export function prettyPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 5)}-${d.slice(5)}` : phone;
}
