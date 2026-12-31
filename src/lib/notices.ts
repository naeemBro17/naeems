import { readGuestClaims } from './guestCheckout';
import { pushKey } from './push';
import { supabase } from './supabase';

/** Fix 174: one message in the list behind the bell on Home. */
export interface Notice {
  id: string;
  kind: string;
  title: string;
  body: string;
  created_at: string;
  order_number: string | null;
  /** A shop page, Steadfast's tracking page, or '' (nothing to open). */
  url: string;
}

const READ_UP_TO = 'nph_notices_read';

/** Nobody signed in, no guest order, never turned on: nothing to ask for. */
export function mayHaveNotices(signedIn: boolean): boolean {
  return signedIn || pushKey() !== null || readGuestClaims().length > 0;
}

export async function fetchNotices(): Promise<Notice[]> {
  const { data, error } = await supabase.rpc('my_notices', { p_key: pushKey(), p_claims: readGuestClaims() });
  // Before the database update ran there is no such list: an empty bell.
  if (error || !Array.isArray(data)) return [];
  return data as Notice[];
}

export function readUpTo(): string {
  try {
    return localStorage.getItem(READ_UP_TO) ?? '';
  } catch {
    return '';
  }
}

export function markReadUpTo(notices: Notice[]): void {
  const newest = notices.reduce((max, n) => (n.created_at > max ? n.created_at : max), readUpTo());
  try {
    localStorage.setItem(READ_UP_TO, newest);
  } catch {
    // The dots simply stay.
  }
}

export function unreadCount(notices: Notice[], upTo: string): number {
  return notices.filter((n) => n.created_at > upTo).length;
}

/** "9+" keeps the little circle a circle. */
export function badgeText(count: number): string {
  return count > 9 ? '9+' : String(count);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Just now", "5 minutes ago", "Yesterday", "3 weeks ago". */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const ms = Math.max(0, now - new Date(iso).getTime());
  const say = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} ago`;
  if (ms < MINUTE) return 'Just now';
  if (ms < HOUR) return say(Math.floor(ms / MINUTE), 'minute');
  if (ms < DAY) return say(Math.floor(ms / HOUR), 'hour');
  const days = Math.floor(ms / DAY);
  if (days === 1) return 'Yesterday';
  if (days < 7) return say(days, 'day');
  if (days < 31) return say(Math.floor(days / 7), 'week');
  return say(Math.floor(days / 30), 'month');
}
