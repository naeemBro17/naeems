import { beforeEach, describe, expect, it } from 'vitest';
import { badgeText, markReadUpTo, mayHaveNotices, readUpTo, timeAgo, unreadCount, type Notice } from './notices';
import { browserCanPush, keyBytes, notNowCount, readArrival, rememberNotNow, sameKey } from './push';

const notice = (id: string, created_at: string): Notice => ({ id, kind: 'confirmed', title: 't', body: 'b', created_at, order_number: null, url: '' });

beforeEach(() => localStorage.clear());

describe('Fix 174: what came in with the address', () => {
  const id = '0b5a1f0e-1111-4222-8333-444455556666';
  const code = 'a'.repeat(64);

  it('takes the private parts out and keeps the rest', () => {
    expect(readArrival('/', `?inbox=1&n=${id}`)).toEqual({ clean: '/?inbox=1', tapped: id, follow: null, cart: null });
    expect(readArrival(`/orders/${id}`, `?n=${id}`).clean).toBe(`/orders/${id}`);
    expect(readArrival('/', `?inbox=1&follow=${code}`)).toEqual({ clean: '/?inbox=1', tapped: null, follow: code, cart: null });
  });

  it('ignores anything that does not look right', () => {
    expect(readArrival('/', '?n=1&follow=<script>')).toEqual({ clean: '/', tapped: null, follow: null, cart: null });
  });
});

describe('Fix 174: the bell', () => {
  it('counts only what is newer than the last look, 9+ at most', () => {
    const list = [notice('b', '2026-12-31T10:00:00Z'), notice('a', '2026-12-30T10:00:00Z')];
    expect(unreadCount(list, readUpTo())).toBe(2);
    markReadUpTo(list);
    expect(unreadCount(list, readUpTo())).toBe(0);
    expect(unreadCount([notice('c', '2026-12-31T11:00:00Z'), ...list], readUpTo())).toBe(1);
    expect([badgeText(9), badgeText(10)]).toEqual(['9', '9+']);
  });

  it('a stranger who never ordered costs no database call', () => {
    expect(mayHaveNotices(false)).toBe(false);
    localStorage.setItem('nph_guest_claims', JSON.stringify([{ order_id: 'x', token: 'y' }]));
    expect(mayHaveNotices(false)).toBe(true);
    expect(mayHaveNotices(true)).toBe(true);
  });

  it('says the time in plain words', () => {
    const now = Date.parse('2026-12-31T12:00:00Z');
    const at = (ms: number) => timeAgo(new Date(now - ms).toISOString(), now);
    expect([at(5_000), at(60_000), at(2 * 3600_000), at(30 * 3600_000), at(3 * 86400_000), at(21 * 86400_000), at(65 * 86400_000)]).toEqual([
      'Just now', '1 minute ago', '2 hours ago', 'Yesterday', '3 days ago', '3 weeks ago', '2 months ago',
    ]);
  });
});

describe('Fix 174: this phone', () => {
  it("never offers it inside Messenger's own browser", () => {
    expect(browserCanPush({ inApp: true, platform: 'android' })).toBe(false);
  });

  it('knows when its address belongs to an older key', () => {
    const key = keyBytes('AQID');
    expect(Array.from(key)).toEqual([1, 2, 3]);
    expect(sameKey(new Uint8Array([1, 2, 3]).buffer, key)).toBe(true);
    expect(sameKey(new Uint8Array([1, 2, 4]).buffer, key)).toBe(false);
    expect(sameKey(null, key)).toBe(false);
  });

  it('remembers "Not now"', () => {
    rememberNotNow();
    rememberNotNow();
    expect(notNowCount()).toBe(2);
  });
});
