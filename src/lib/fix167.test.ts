import { describe, expect, it } from 'vitest';
import { groupByDay, orderPayMark } from './orderRows';
import { soldOutLast } from './shopOrder';
import { concernTitle } from './homeContent';
import { isDraftEmpty, type NewOrderDraftData } from './newOrderDraft';
import type { ProductListItem } from '../types';

const NOW = new Date('2026-12-30T08:00:00Z'); // 2:00 PM in Dhaka

const at = (iso: string, id: string) => ({ id, created_at: iso });

describe('Fix 167: groupByDay', () => {
  it('today, yesterday, this year and another year', () => {
    const days = groupByDay(
      [at('2026-12-30T05:00:00Z', 'a'), at('2026-12-29T05:00:00Z', 'b'), at('2026-12-28T05:00:00Z', 'c'), at('2025-12-28T05:00:00Z', 'd')],
      NOW
    );
    expect(days.map((d) => [d.label, d.date])).toEqual([
      ['Today', '30 Dec'],
      ['Yesterday', '29 Dec'],
      ['28 Dec', null],
      ['28 Dec 2025', null],
    ]);
  });

  it('cuts days at midnight in Dhaka, not UTC', () => {
    // 17:59 UTC is 11:59 PM in Dhaka; 18:00 UTC is midnight.
    const days = groupByDay([at('2026-12-29T18:00:00Z', 'a'), at('2026-12-29T17:59:00Z', 'b')], NOW);
    expect(days.map((d) => d.label)).toEqual(['Today', 'Yesterday']);
  });

  it('never re-sorts the list', () => {
    const days = groupByDay([at('2026-12-28T05:00:00Z', 'a'), at('2026-12-29T05:00:00Z', 'b'), at('2026-12-28T06:00:00Z', 'c')], NOW);
    expect(days.map((d) => d.orders.map((o) => o.id))).toEqual([['a'], ['b'], ['c']]);
  });

  it('keeps orders of one day together in their order', () => {
    const days = groupByDay([at('2026-12-28T09:00:00Z', 'a'), at('2026-12-28T05:00:00Z', 'b')], NOW);
    expect(days).toHaveLength(1);
    expect(days[0].orders.map((o) => o.id)).toEqual(['a', 'b']);
  });
});

describe('Fix 167: orderPayMark', () => {
  const o = (status: string, total: number, collect_mode: string | null = 'cod') =>
    ({ status, total, collect_mode }) as Parameters<typeof orderPayMark>[0];

  it('cancelled and returned show nothing', () => {
    expect(orderPayMark(o('cancelled', 100), 100)).toBeNull();
    expect(orderPayMark(o('returned', 100), 100)).toBeNull();
  });
  it('paid is grey', () => {
    expect(orderPayMark(o('delivered', 100), 0)).toEqual({ text: 'Paid', red: false });
    expect(orderPayMark(o('confirmed', 100), 0)).toEqual({ text: 'Paid', red: false });
  });
  it('delivered with money due is red', () => {
    expect(orderPayMark(o('delivered', 2300), 2300)).toEqual({ text: 'Unpaid', red: true });
    expect(orderPayMark(o('delivered', 7596), 749)).toEqual({ text: '৳749 due', red: true });
  });
  it('pays later is red before delivery', () => {
    expect(orderPayMark(o('confirmed', 2399, 'pay_later'), 2399)).toEqual({ text: 'Pays later', red: true });
  });
  it('cash on delivery is grey', () => {
    expect(orderPayMark(o('in_transit', 2730), 2730)).toEqual({ text: 'COD', red: false });
    expect(orderPayMark(o('in_transit', 5480), 4480)).toEqual({ text: 'COD ৳4,480', red: false });
    expect(orderPayMark(o('pending', 100, null), 100)).toEqual({ text: 'COD', red: false });
  });
});

describe('Fix 167: soldOutLast', () => {
  const p = (id: string, stock: number | null, status: ProductListItem['stock_status'] = 'in_stock', keep = false) =>
    ({ id, stock_quantity: stock, stock_status: status, keep_selling: keep }) as ProductListItem;

  it('sold out last, each part in its own order', () => {
    const list = [p('a', 0), p('b', 5), p('c', null, 'out_of_stock'), p('d', null), p('e', 0, 'in_stock', true)];
    expect(soldOutLast(list).map((x) => x.id)).toEqual(['b', 'd', 'e', 'a', 'c']);
  });
  it('does not change the list it was given', () => {
    const list = [p('a', 0), p('b', 5)];
    soldOutLast(list);
    expect(list.map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('Fix 167: concernTitle', () => {
  it('Hyperpigmentation reads Dark spots', () => {
    expect(concernTitle('Hyperpigmentation', ['Acne', 'Hyperpigmentation'])).toBe('Dark spots');
    expect(concernTitle('hyperpigmentation', ['hyperpigmentation'])).toBe('Dark spots');
  });
  it('keeps both names when Home has its own Dark spots card', () => {
    expect(concernTitle('Hyperpigmentation', ['Hyperpigmentation', 'Dark spots'])).toBe('Hyperpigmentation');
    expect(concernTitle('Dark spots', ['Hyperpigmentation', 'Dark spots'])).toBe('Dark spots');
  });
  it('other names stay as they are', () => {
    expect(concernTitle('Acne', ['Acne'])).toBe('Acne');
  });
});

describe('Fix 167: isDraftEmpty and the courier note', () => {
  const empty: NewOrderDraftData = {
    source: null,
    address: { fullName: '', phone: '', division: '', district: '', thana: '', fullAddress: '' },
    altPhone: '',
    pickedCustomer: null,
    customerQuery: '',
    lines: [],
    zone: 'inside_dhaka',
    zoneTouched: false,
    zoneFromSource: false,
    feeInput: '70',
    orderDiscountInput: '0',
    discountReason: null,
    discountNote: '',
    paidNowInput: '',
    paidMethod: null,
    paidTrxId: '',
    collectMode: 'cod',
    markDelivered: false,
    adminNote: '',
  };
  it('an old draft without a courier note is still read', () => {
    expect(isDraftEmpty(empty)).toBe(true);
  });
  it('a typed courier note is worth keeping', () => {
    expect(isDraftEmpty({ ...empty, courierNote: 'Call first' })).toBe(false);
    expect(isDraftEmpty({ ...empty, courierNote: '   ' })).toBe(true);
  });
});
