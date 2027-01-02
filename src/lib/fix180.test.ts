import { describe, expect, it } from 'vitest';
import { bookedOutsideSite, SITE_ORDER_NUMBER } from '../../supabase/functions/_shared/steadfastPayouts';
import { orderDigits } from '../components/admin/OrderActionCards';
import { byOrderNumber } from './invoice/invoicePrints';

describe('Fix 180: order numbers by year', () => {
  it('a payout line of an old or a new order number is ours', () => {
    for (const number of ['NM-1979', 'nm-1979', 'NM27-10001', 'NM28-10050', 'nm27-10001']) {
      expect(SITE_ORDER_NUMBER.test(number), number).toBe(true);
      expect(bookedOutsideSite({ reason: 'order_not_found', invoice: number }), number).toBe(false);
    }
    for (const other of ['', 'N/A', 'SS1046', 'NM2710001', 'NM-', 'NM127-5', '27-10001']) {
      expect(bookedOutsideSite({ reason: 'order_not_found', invoice: other }), other).toBe(true);
    }
  });

  it('a careful action asks for the last number, not the year', () => {
    expect(orderDigits('NM-2851')).toBe('2851');
    expect(orderDigits('NM27-10001')).toBe('10001');
    expect(orderDigits('SS0801')).toBe('0801');
  });

  it('a printed pile runs from the older numbers to the newer', () => {
    const sorted = ['NM28-10001', 'NM27-10010', 'NM-12484', 'NM27-10002'].map((order_number) => ({ order_number })).sort(byOrderNumber);
    expect(sorted.map((o) => o.order_number)).toEqual(['NM-12484', 'NM27-10002', 'NM27-10010', 'NM28-10001']);
  });
});
