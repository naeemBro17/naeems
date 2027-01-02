import { describe, expect, it } from 'vitest';
import type { Order } from '../types';
import {
  earliestListMonth,
  isKaarbarOrderNumber,
  mergeOrderLists,
  mergePaymentMaps,
  needsKaarbarOrders,
  reminderOrderId,
} from './kaarbarOrders';
import { previousBalanceWarning } from './kaarbar/merge';
import { MANUAL_ORDER_SOURCES, ORDER_SOURCE_LABELS, computeMonthlySummary, isKaarbarOrder, sendsByCourier } from './manualOrders';
import { historyPaymentTitle, isHistoryPayment, type OrderPayment } from './payments';
import { sourceLabel } from './reports/sheets';

/* Batch 74: old Kaarbar bills are orders with source 'kaarbar'. */

const order = (id: string, createdAt: string, source: Order['source'] = 'web'): Order =>
  ({
    id,
    order_number: source === 'kaarbar' ? `SS${id}` : `NM-${id}`,
    created_at: createdAt,
    source,
    status: 'delivered',
    total: 100,
    subtotal: 100,
    discount: 0,
    list_value: 100,
    free_value: 0,
    delivery_zone: 'hand_delivered',
    steadfast_consignment_id: null,
  }) as unknown as Order;

const payment = (over: Partial<OrderPayment>): OrderPayment => ({
  id: 'p',
  order_id: 'o',
  kind: 'payment',
  amount: 100,
  method: 'cash',
  trx_id: null,
  paid_at: '2026-12-01T06:00:00Z',
  note: null,
  source: 'manual',
  created_by_username: null,
  updated_by_username: null,
  ...over,
});

describe('the Kaarbar source', () => {
  it('has the label "Kaarbar" on orders and in reports', () => {
    expect(ORDER_SOURCE_LABELS.kaarbar).toBe('Before the website');
    expect(sourceLabel('kaarbar')).toBe('Before the website');
  });

  it('can never be picked for a new order or in Edit order', () => {
    expect(MANUAL_ORDER_SOURCES.map((s) => s.id)).not.toContain('kaarbar');
  });

  it('is an old Kaarbar order, never sent by courier', () => {
    const old = order('0945', '2026-03-01T06:00:00Z', 'kaarbar');
    expect(isKaarbarOrder(old)).toBe(true);
    expect(isKaarbarOrder(order('1', '2026-11-01T06:00:00Z'))).toBe(false);
    expect(sendsByCourier({ ...old, delivery_zone: 'inside_dhaka' })).toBe(false);
  });

  it('is counted under its own source in the month summary', () => {
    const now = new Date('2025-08-20T06:00:00Z');
    const s = computeMonthlySummary([order('0801', '2025-08-10T06:00:00Z', 'kaarbar')], now);
    expect(s.bySource.kaarbar).toBe(1);
  });
});

describe('the Orders list loads old orders only when needed', () => {
  const base = { month: '2026-11', searching: false, sourceFilter: 'all', firstMonth: '2025-08', lastMonth: '2026-09' };

  it('not for this month or any month after the last old order', () => {
    expect(needsKaarbarOrders(base)).toBe(false);
    expect(needsKaarbarOrders({ ...base, month: '2026-10' })).toBe(false);
  });

  it('for a month that can hold them, All, a search, or the Kaarbar filter', () => {
    expect(needsKaarbarOrders({ ...base, month: '2026-09' })).toBe(true);
    // Fix 179: an old order moved to November brings its month along.
    expect(needsKaarbarOrders({ ...base, month: '2026-10', lastMonth: '2026-11' })).toBe(true);
    expect(needsKaarbarOrders({ ...base, month: '2025-08' })).toBe(true);
    expect(needsKaarbarOrders({ ...base, month: 'all' })).toBe(true);
    expect(needsKaarbarOrders({ ...base, searching: true })).toBe(true);
    expect(needsKaarbarOrders({ ...base, sourceFilter: 'kaarbar' })).toBe(true);
  });

  it('not for a month before the first old order', () => {
    expect(needsKaarbarOrders({ ...base, month: '2025-07' })).toBe(false);
  });

  it('never when there are none (the SQL is not run yet)', () => {
    expect(needsKaarbarOrders({ ...base, month: 'all', searching: true, sourceFilter: 'kaarbar', firstMonth: null, lastMonth: null })).toBe(false);
  });

  it('the month bar reaches back to the first old order', () => {
    expect(earliestListMonth('2026-10', '2025-08')).toBe('2025-08');
    expect(earliestListMonth('2026-10', null)).toBe('2026-10');
  });

  it('one list, newest first; payments of both loads together', () => {
    const merged = mergeOrderLists([order('2', '2026-11-02T06:00:00Z')], [order('0801', '2025-08-10T06:00:00Z', 'kaarbar')]);
    expect(merged.map((o) => o.id)).toEqual(['2', '0801']);
    expect(mergeOrderLists([order('2', '2026-11-02T06:00:00Z')], null)).toHaveLength(1);
    const a = new Map([['x', [payment({ id: 'a', order_id: 'x' })]]]);
    const b = new Map([['x', [payment({ id: 'b', order_id: 'x', source: 'kaarbar_bill' })]]]);
    expect(mergePaymentMaps(a, b)?.get('x')?.map((p) => p.id)).toEqual(['a', 'b']);
    expect(mergePaymentMaps(null, b)).toBeNull();
  });
});

describe('the due reminder never links to an old Kaarbar order', () => {
  it('links to the latest unpaid website order', () => {
    expect(reminderOrderId(500, { latest_unpaid_order_id: 'w1', latest_unpaid_order_number: 'NM-8482' })).toBe('w1');
  });

  it('no link for an old Kaarbar order, nothing due, or no order', () => {
    expect(isKaarbarOrderNumber('SS0945')).toBe(true);
    expect(isKaarbarOrderNumber('NM-8482')).toBe(false);
    expect(reminderOrderId(500, { latest_unpaid_order_id: 'k1', latest_unpaid_order_number: 'SS0820' })).toBeNull();
    expect(reminderOrderId(0, { latest_unpaid_order_id: 'w1', latest_unpaid_order_number: 'NM-1' })).toBeNull();
    expect(reminderOrderId(500, { latest_unpaid_order_id: null, latest_unpaid_order_number: null })).toBeNull();
  });
});

describe('payments on an older order (Fix 179)', () => {
  it('what it came with reads and works like any payment; a balance share is read only', () => {
    expect(isHistoryPayment(payment({ source: 'kaarbar_bill' }))).toBe(false);
    expect(isHistoryPayment(payment({ source: 'previous_payment' }))).toBe(true);
    expect(isHistoryPayment(payment({ source: 'manual' }))).toBe(false);
    expect(historyPaymentTitle(payment({ source: 'kaarbar_bill' }))).toBeNull();
    expect(historyPaymentTitle(payment({ source: 'previous_payment', paid_at: '2026-12-01T06:00:00Z' }))).toBe(
      'Part of a balance payment, 1 Dec 2026'
    );
    expect(historyPaymentTitle(payment({ source: 'manual' }))).toBeNull();
  });
});

describe('Merge old data warns when the bills ask more than the previous balance', () => {
  it('no warning when the previous balance covers the bills', () => {
    expect(previousBalanceWarning(5950, 5950)).toBeNull();
    expect(previousBalanceWarning(0, 0)).toBeNull();
  });

  it('a plain warning with the difference that shows as a credit', () => {
    const text = previousBalanceWarning(5300, 1000);
    expect(text).toContain('৳5,300');
    expect(text).toContain('৳4,300');
    expect(text).toContain('total due stays the same');
  });
});
