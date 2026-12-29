import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ supabase: {} }));

import { MINUS, minusStockText, netStock, owedLabel, owedMap, pickerMinusText, productOwedLabel, soldWithoutStockText, type Owed } from './netStock';

// Fix 160: the minus stock number is only worked out for the screen.

describe('netStock', () => {
  it('nothing owed: unchanged (null)', () => {
    expect(netStock(0, 0)).toBeNull();
    expect(netStock(5, 0)).toBeNull();
    expect(netStock(0, -2)).toBeNull();
  });

  it('owed 3 and stock 0 gives -3', () => {
    expect(netStock(0, 3)).toBe(-3);
    expect(minusStockText(-3, 'pcs', 1)).toBe(`${MINUS}3`);
  });

  it('owed with pack units: whole packs x pack size minus owed units', () => {
    expect(netStock(0, 946, 473)).toBe(-946);
    expect(minusStockText(-946, 'ml', 473)).toBe(`${MINUS}2 packs`);
    expect(netStock(0, 250, 473)).toBe(-250);
    expect(minusStockText(-250, 'ml', 473)).toBe(`${MINUS}250 ml`);
    expect(soldWithoutStockText(250, 'ml', 473)).toBe('250 ml sold without stock');
    expect(soldWithoutStockText(473, 'ml', 473)).toBe('1 pack sold without stock');
    // One pack on the shelf covers 250 ml owed: no minus.
    expect(netStock(1, 250, 473)).toBeNull();
  });

  it('Inventory mode Off: unchanged', () => {
    expect(netStock(0, 3, 1, false)).toBeNull();
    expect(owedLabel(0, { units: 3, packSize: 1, unit: 'pcs' }, false)).toBeNull();
  });

  it('never a minus when owed is 0, nor when stock covers it, nor when stock is not counted', () => {
    for (const stock of [0, 1, 4, 100]) expect(netStock(stock, 0)).toBeNull();
    expect(netStock(3, 3)).toBeNull();
    expect(netStock(5, 3)).toBeNull();
    expect(netStock(null, 3)).toBeNull();
    expect(netStock(undefined, 3)).toBeNull();
  });

  it('the label: minus number and the exact small line', () => {
    expect(owedLabel(0, { units: 3, packSize: 1, unit: 'pcs' }, true)).toEqual({ minus: `${MINUS}3`, note: '3 sold without stock' });
    expect(owedLabel(1, { units: 3, packSize: 1, unit: 'pcs' }, true)).toEqual({ minus: `${MINUS}2`, note: '3 sold without stock' });
    expect(owedLabel(0, undefined, true)).toBeNull();
  });
});

describe('owedMap', () => {
  it('adds up the open units per product / option with their pack size', () => {
    const packs = new Map([
      ['p1:', { pack_size: 1, stock_unit: 'pcs' as const }],
      ['p2:v1', { pack_size: 473, stock_unit: 'ml' as const }],
    ]);
    const map = owedMap(
      [
        { product_id: 'p1', variant_id: null, units: 1 },
        { product_id: 'p1', variant_id: null, units: 2 },
        { product_id: 'p2', variant_id: 'v1', units: 250 },
        { product_id: 'p3', variant_id: null, units: 0 },
      ],
      packs
    );
    expect(map.get('p1:')).toEqual({ units: 3, packSize: 1, unit: 'pcs' });
    expect(map.get('p2:v1')).toEqual({ units: 250, packSize: 473, unit: 'ml' });
    expect(map.has('p3:')).toBe(false);
  });
});

describe('productOwedLabel (Products list row: the product and its options together)', () => {
  const pcs = (units: number): Owed => ({ units, packSize: 1, unit: 'pcs' });

  it('no owed lines: unchanged', () => {
    expect(productOwedLabel('p1', 0, [], new Map(), true)).toBeNull();
  });

  it('product and option owed together', () => {
    const owed = new Map([
      ['p1:', pcs(3)],
      ['p1:v1', pcs(2)],
    ]);
    expect(productOwedLabel('p1', 0, [{ id: 'v1', stock_quantity: 0 }], owed, true)).toEqual({ minus: `${MINUS}5`, note: '5 sold without stock' });
    // Stock on another option covers part of it.
    expect(productOwedLabel('p1', 0, [{ id: 'v1', stock_quantity: 4 }], owed, true)).toEqual({ minus: `${MINUS}1`, note: '5 sold without stock' });
    expect(productOwedLabel('p1', 0, [{ id: 'v1', stock_quantity: 5 }], owed, true)).toBeNull();
  });

  it('options with different pack sizes: unchanged', () => {
    const owed = new Map<string, Owed>([
      ['p1:', pcs(1)],
      ['p1:v1', { units: 100, packSize: 473, unit: 'ml' }],
    ]);
    expect(productOwedLabel('p1', 0, [{ id: 'v1', stock_quantity: 0 }], owed, true)).toBeNull();
  });

  it('Inventory mode Off: unchanged', () => {
    expect(productOwedLabel('p1', 0, [], new Map([['p1:', pcs(3)]]), false)).toBeNull();
  });
});

describe('pickerMinusText (Fix 164: staff product pickers)', () => {
  const pcs: Owed = { units: 3, packSize: 1, unit: 'pcs' };
  const ml: Owed = { units: 250, packSize: 100, unit: 'ml' };
  it('pieces get "pcs", like the Products list', () => {
    expect(pickerMinusText(0, pcs, true)).toBe(`${MINUS}3 pcs`);
  });
  it('pack products: whole packs or units', () => {
    expect(pickerMinusText(0, { units: 200, packSize: 100, unit: 'ml' }, true)).toBe(`${MINUS}2 packs`);
    expect(pickerMinusText(0, ml, true)).toBe(`${MINUS}250 ml`);
  });
  it('nothing owed, stock left, Inventory mode Off or not counted: the picker keeps its own text', () => {
    expect(pickerMinusText(0, undefined, true)).toBeNull();
    expect(pickerMinusText(5, pcs, true)).toBeNull();
    expect(pickerMinusText(0, pcs, false)).toBeNull();
    expect(pickerMinusText(null, pcs, true)).toBeNull();
  });
});
