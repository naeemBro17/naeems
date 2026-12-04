import { bdPhoneKey } from './phone';

/** Fix 74.1: which of a customer's numbers is used for delivery and which
 *  for WhatsApp (migration-071). Null = the main number. */
export interface ContactRoles {
  delivery: string | null;
  whatsapp: string | null;
}

export type NumberRole = 'delivery' | 'whatsapp';

export const NO_ROLES: ContactRoles = { delivery: null, whatsapp: null };

/**
 * The number to use for one role: the number picked for it while it is
 * still one of the customer's numbers, else the main number. A removed
 * number gives its role back to the main number this way, even before the
 * database has forgotten it.
 */
export function numberForRole(
  roles: ContactRoles,
  role: NumberRole,
  mainPhone: string,
  numbers: readonly string[]
): string {
  const picked = roles[role];
  if (!picked) return mainPhone;
  const key = bdPhoneKey(picked);
  const known = numbers.some((n) => bdPhoneKey(n) === key) || bdPhoneKey(mainPhone) === key;
  return known ? picked : mainPhone;
}

/** Whether a number holds a role (the main number holds every role no
 *  other number holds). */
export function hasRole(
  roles: ContactRoles,
  role: NumberRole,
  phone: string,
  mainPhone: string,
  numbers: readonly string[]
): boolean {
  return bdPhoneKey(numberForRole(roles, role, mainPhone, numbers)) === bdPhoneKey(phone);
}

/** A name Naeem may save: 2 to 80 characters after trimming (the
 *  database checks the same). */
export function nameProblem(name: string): string | null {
  const length = Array.from(name.trim()).length;
  if (length < 2) return 'Type at least 2 characters.';
  if (length > 80) return 'Keep the name under 80 characters.';
  return null;
}

/** "Customer since Sep 2025": the earlier of the first order and the day
 *  they joined (or were added). */
export function customerSince(firstOrderAt: string | null, joinedAt: string | null): string | null {
  const times = [firstOrderAt, joinedAt].filter((t): t is string => Boolean(t)).map((t) => new Date(t).getTime());
  if (times.length === 0) return null;
  return new Date(Math.min(...times)).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', month: 'short', year: 'numeric' });
}

export interface SearchableOrder {
  order_number: string;
  note: string | null;
}

/** The orders matching the customer page's search: order number, private
 *  note, or a product name in the order. */
export function matchOrders<T extends SearchableOrder & { id: string }>(
  orders: readonly T[],
  term: string,
  productNames: ReadonlyMap<string, string>
): T[] {
  const q = term.trim().toLowerCase();
  if (!q) return [...orders];
  return orders.filter(
    (o) =>
      o.order_number.toLowerCase().includes(q) ||
      (o.note ?? '').toLowerCase().includes(q) ||
      (productNames.get(o.id) ?? '').toLowerCase().includes(q)
  );
}
