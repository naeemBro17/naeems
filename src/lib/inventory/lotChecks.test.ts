import { describe, expect, it } from 'vitest';
import { lotWithReceipt, priceLooksWrong, receiptKey, similarLot, type DraftUnits } from './lotChecks';
import type { LotSummary } from './types';

function lot(id: string, supplier: string, date: string, items: [string, string | null, number][], kind: LotSummary['kind'] = 'purchase'): LotSummary {
  return {
    id,
    code: `L-${id}`,
    kind,
    source_type: 'import',
    country: 'Bangladesh',
    supplier,
    supplier_id: null,
    lot_date: date,
    currency: 'BDT',
    exchange_rate: 1,
    costs_pending: false,
    notes: '',
    opening_weight_percent: null,
    opening_weight_added_bdt: null,
    created_by_username: 'naeem',
    created_at: `${date}T10:00:00Z`,
    updated_at: `${date}T10:00:00Z`,
    lot_items: items.map(([product_id, variant_id, qty]) => ({ product_id, variant_id, qty, qty_remaining: qty, unit_price_bdt: 100, alloc_other_paisa: 0 })),
  };
}

describe('receiptKey', () => {
  it('ignores case, spaces and punctuation', () => {
    expect(receiptKey('BKB-10482')).toBe('bkb10482');
    expect(receiptKey('bkb 10482')).toBe('bkb10482');
    expect(receiptKey('BKB10482')).toBe('bkb10482');
    expect(receiptKey(' - / ')).toBe('');
  });
  it('keeps letters of other alphabets', () => {
    expect(receiptKey('রসদ-১২')).toBe('রসদ১২');
  });
});

describe('lotWithReceipt', () => {
  const lots = [lot('27', 'BKB', '2026-12-27', []), lot('20', 'Arogga', '2026-12-20', [])];
  const nos = new Map([
    ['27', 'BKB-10482'],
    ['20', 'A1'],
  ]);
  it('finds the same number written another way', () => {
    expect(lotWithReceipt('bkb 10482', 'BKB', lots, nos, null)?.id).toBe('27');
  });
  it('a long number matches another supplier too', () => {
    expect(lotWithReceipt('BKB10482', 'Someone else', lots, nos, null)?.id).toBe('27');
  });
  it('a short number matches only the same supplier', () => {
    expect(lotWithReceipt('a1', 'arogga ', lots, nos, null)?.id).toBe('20');
    expect(lotWithReceipt('A1', 'BKB', lots, nos, null)).toBeNull();
  });
  it('never the lot being edited, never an empty number', () => {
    expect(lotWithReceipt('BKB-10482', 'BKB', lots, nos, '27')).toBeNull();
    expect(lotWithReceipt('  ', 'BKB', lots, nos, null)).toBeNull();
    expect(lotWithReceipt('X', 'BKB', lots, new Map([['27', '']]), null)).toBeNull();
  });
});

describe('similarLot', () => {
  const rows: DraftUnits[] = [
    { key: 'a:', units: 5 },
    { key: 'b:v1', units: 3 },
    { key: 'c:', units: 6 },
    { key: 'd:', units: 4 },
  ];
  const old = lot('27', 'BKB', '2026-12-27', [
    ['a', null, 5],
    ['b', 'v1', 3],
    ['c', null, 6],
    ['d', null, 4],
  ]);
  it('the same bill entered twice', () => {
    expect(similarLot(' bkb', '2026-12-29', rows, [old], null)).toEqual({ lot: old, same: 4, of: 4 });
  });
  it('half the rows the same is enough; fewer is not', () => {
    const half = lot('h', 'BKB', '2026-12-27', [
      ['a', null, 5],
      ['b', 'v1', 3],
      ['c', null, 1],
      ['d', null, 1],
    ]);
    expect(similarLot('BKB', '2026-12-29', rows, [half], null)?.same).toBe(2);
    const one = lot('o', 'BKB', '2026-12-27', [
      ['a', null, 5],
      ['b', 'v1', 1],
      ['c', null, 1],
      ['d', null, 1],
    ]);
    expect(similarLot('BKB', '2026-12-29', rows, [one], null)).toBeNull();
  });
  it('a different number of units is not the same row', () => {
    const other = lot('x', 'BKB', '2026-12-27', [['a', null, 6]]);
    expect(similarLot('BKB', '2026-12-29', [{ key: 'a:', units: 5 }], [other], null)).toBeNull();
  });
  it('two draft rows of one product count together', () => {
    const one = lot('x', 'BKB', '2026-12-27', [['a', null, 5]]);
    const split = [
      { key: 'a:', units: 2 },
      { key: 'a:', units: 3 },
    ];
    expect(similarLot('BKB', '2026-12-27', split, [one], null)?.same).toBe(1);
  });
  it('more than 7 days apart, another supplier, the opening lot or the lot itself: no', () => {
    expect(similarLot('BKB', '2027-01-03', rows, [old], null)).not.toBeNull();
    expect(similarLot('BKB', '2027-01-04', rows, [old], null)).toBeNull();
    expect(similarLot('Arogga', '2026-12-29', rows, [old], null)).toBeNull();
    expect(similarLot('BKB', '2026-12-29', rows, [{ ...old, kind: 'opening' }], null)).toBeNull();
    expect(similarLot('BKB', '2026-12-29', rows, [old], '27')).toBeNull();
  });
  it('no supplier, no rows or no date: no', () => {
    expect(similarLot('', '2026-12-29', rows, [old], null)).toBeNull();
    expect(similarLot('BKB', '2026-12-29', [], [old], null)).toBeNull();
    expect(similarLot('BKB', '', rows, [old], null)).toBeNull();
  });
  it('picks the lot with the most rows the same', () => {
    const two = lot('2', 'BKB', '2026-12-26', [
      ['a', null, 5],
      ['b', 'v1', 3],
    ]);
    expect(similarLot('BKB', '2026-12-29', rows.slice(0, 2), [two, old], null)?.lot.id).toBe('2');
  });
});

describe('priceLooksWrong', () => {
  it('less than half or more than double of last time', () => {
    expect(priceLooksWrong(95, 932)).toBe(true);
    expect(priceLooksWrong(2000, 932)).toBe(true);
    expect(priceLooksWrong(950, 932)).toBe(false);
    expect(priceLooksWrong(466, 932)).toBe(false);
    expect(priceLooksWrong(1864, 932)).toBe(false);
  });
  it('nothing to compare with: no warning', () => {
    expect(priceLooksWrong(95, undefined)).toBe(false);
    expect(priceLooksWrong(95, 0)).toBe(false);
    expect(priceLooksWrong(0, 932)).toBe(false);
    expect(priceLooksWrong(Number.NaN, 932)).toBe(false);
  });
});
