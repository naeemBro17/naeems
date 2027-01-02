import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, visibleNavItems } from './adminNav';
import { dhakaWhen } from './dhakaWhen';
import { needsKaarbarOrders } from './kaarbarOrders';
import { orderHistoryNote } from './orderHistoryNotes';
import { ORDER_SOURCE_LABELS } from './manualOrders';

/** Fix 179: one book. Old and new orders work and read the same. */
describe('Fix 179: one list by date', () => {
  const need = (month: string) =>
    needsKaarbarOrders({ month, searching: false, sourceFilter: 'all', firstMonth: '2025-08', lastMonth: '2026-11' });

  it('every month between the first and the last older order shows them', () => {
    expect(['2025-08', '2026-03', '2026-10', '2026-11'].map(need)).toEqual([true, true, true, true]);
    expect(need('2026-12')).toBe(false);
  });
});

describe('Fix 179: the year shows when it is not this year', () => {
  const now = new Date('2027-01-01T12:00:00Z');
  it('another year, this year, and the turn of the year in Bangladesh', () => {
    expect(dhakaWhen('2025-08-10T06:00:00Z', now)).toMatch(/^10 Aug 2025, 12:00/);
    expect(dhakaWhen('2027-01-01T06:00:00Z', now)).toMatch(/^1 Jan, 12:00/);
    expect(dhakaWhen('2026-12-31T19:00:00Z', now)).toMatch(/^1 Jan, /);
  });
});

describe('Fix 179: no word of another system', () => {
  it('no "old bill" remark in an order\'s history, other notes as they are', () => {
    expect(orderHistoryNote('Old Kaarbar bill SS0801')).toBe('');
    expect(orderHistoryNote('Order date set to 1 Jul 2025')).toBe('Order date set to 1 Jul 2025');
  });

  it('not in the order sources or the menu', () => {
    expect(Object.values(ORDER_SOURCE_LABELS).join(' ')).not.toMatch(/kaarbar/i);
    const menu = visibleNavItems({ isAdmin: true, can: () => true });
    expect(menu.some((i) => i.id === 'kaarbar')).toBe(false);
    expect(NAV_ITEMS.some((i) => i.id === 'kaarbar')).toBe(true);
  });
});
