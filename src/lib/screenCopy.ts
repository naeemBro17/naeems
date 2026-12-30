/**
 * Fix 171: what an admin screen showed last, kept in memory while the app is
 * open. Opening the same screen again shows it at once; fresh data replaces
 * it. For SHOWING only: a screen with action buttons keeps them off until
 * the fresh answer has arrived. Keys carry the signed-in user's id.
 */
const MAX_COPIES = 120;
const copies = new Map<string, unknown>();

export function readCopy<T>(key: string | null): T | null {
  return key && copies.has(key) ? (copies.get(key) as T) : null;
}

export function writeCopy<T>(key: string | null, data: T): void {
  if (!key) return;
  copies.delete(key);
  copies.set(key, data);
  if (copies.size > MAX_COPIES) {
    const oldest = copies.keys().next().value;
    if (oldest !== undefined) copies.delete(oldest);
  }
}

export function clearCopies(): void {
  copies.clear();
}
