import { describe, expect, it } from 'vitest';
import { countedMonthText, notFinalText, orderMonthLine } from './orderMonth';

describe('Batch 73: the order Profit card month line', () => {
  it('names created, delivered and counted month (Dhaka dates)', () => {
    // 30 Nov 20:00 Dhaka, delivered 2 Dec 02:49 Dhaka.
    expect(orderMonthLine('2026-11-30T14:00:00Z', '2026-12-01T20:49:42Z', '2026-11', '2026-12-03')).toBe(
      'Created 30 Nov 2026 · Delivered 2 Dec · Counted in November'
    );
  });

  it('leaves out Delivered when not delivered, and adds the year for another year', () => {
    expect(orderMonthLine('2025-12-31T19:00:00Z', null, '2026-01', '2026-12-03')).toBe('Created 1 Jan 2026 · Counted in January');
    expect(orderMonthLine('2025-11-10T06:00:00Z', null, '2025-11', '2026-12-03')).toBe('Created 10 Nov 2025 · Counted in November 2025');
    expect(countedMonthText('2026-11', '2026-12-03')).toBe('November');
  });

  it('says why a profit is not final', () => {
    expect(notFinalText(0, true)).toBeNull();
    expect(notFinalText(1, true)).toBe('Not final: 1 item has no buying price');
    expect(notFinalText(2, false)).toBe('Not final: 2 items have no buying price, Steadfast has not sent final numbers');
    expect(notFinalText(0, false)).toBe('Not final: Steadfast has not sent final numbers');
  });
});
