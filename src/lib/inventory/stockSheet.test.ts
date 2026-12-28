import { describe, expect, it } from 'vitest';
import { buildStockSheetGroups, NO_BRAND, NO_CATEGORY, stockQty, type StockSheetLabels } from './stockSheet';
import type { StockUnit } from './types';

function unit(over: Partial<StockUnit>): StockUnit {
  return {
    product_id: 'p1',
    variant_id: null,
    sku: 'SKU-SECRET-1',
    product_name: 'Product',
    option_label: null,
    is_active: true,
    weight_grams: null,
    weight_source: null,
    site_stock: 3,
    in_stock: true,
    selling_price: 1200,
    lot_pieces_left: 3,
    lot_rows: 1,
    stock_unit: 'pcs',
    pack_size: 1,
    latest_unit_cost: 800,
    ...over,
  };
}

const labels: StockSheetLabels = {
  category: new Map([
    ['a', 'Sunscreen'],
    ['b', 'Moisturiser'],
    ['c', 'Sunscreen'],
  ]),
  brand: new Map([
    ['a', 'Cancer Council'],
    ['b', 'QV'],
    ['c', 'QV'],
  ]),
};

const units: StockUnit[] = [
  unit({ product_id: 'c', product_name: 'Zinc Stick', sku: 'S-3' }),
  unit({ product_id: 'a', product_name: 'Ultra Sunscreen', option_label: '110 ml', sku: 'S-1' }),
  unit({ product_id: 'a', product_name: 'Ultra Sunscreen', option_label: '35 ml', sku: 'S-2' }),
  unit({ product_id: 'b', product_name: 'cream', sku: 'S-4' }),
  unit({ product_id: 'x', product_name: 'Mystery Balm', sku: 'S-5' }),
];

describe('buildStockSheetGroups', () => {
  it("'az' gives one untitled group sorted by name then option", () => {
    const groups = buildStockSheetGroups(units, false, 'az', labels);
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBeNull();
    expect(groups[0].rows.map((r) => `${r.name}|${r.option ?? ''}`)).toEqual([
      'cream|',
      'Mystery Balm|',
      'Ultra Sunscreen|35 ml',
      'Ultra Sunscreen|110 ml',
      'Zinc Stick|',
    ]);
  });

  it("'category' groups A to Z with Other last, rows A to Z inside", () => {
    const groups = buildStockSheetGroups(units, false, 'category', labels);
    expect(groups.map((g) => g.title)).toEqual(['Moisturiser', 'Sunscreen', NO_CATEGORY]);
    expect(groups[1].rows.map((r) => r.name)).toEqual(['Ultra Sunscreen', 'Ultra Sunscreen', 'Zinc Stick']);
    expect(groups[2].rows.map((r) => r.name)).toEqual(['Mystery Balm']);
  });

  it("'brand' groups A to Z with No brand last", () => {
    const groups = buildStockSheetGroups(units, false, 'brand', labels);
    expect(groups.map((g) => g.title)).toEqual(['Cancer Council', 'QV', NO_BRAND]);
    expect(groups[1].rows.map((r) => r.name)).toEqual(['cream', 'Zinc Stick']);
    expect(groups[2].rows.map((r) => r.name)).toEqual(['Mystery Balm']);
  });

  it('a blank label counts as missing', () => {
    const blank: StockSheetLabels = { category: new Map([['a', '  ']]), brand: new Map() };
    const groups = buildStockSheetGroups([unit({ product_id: 'a' })], false, 'category', blank);
    expect(groups.map((g) => g.title)).toEqual([NO_CATEGORY]);
  });

  it('the same total in every order', () => {
    const count = (mode: 'az' | 'category' | 'brand') =>
      buildStockSheetGroups(units, false, mode, labels).reduce((n, g) => n + g.rows.length, 0);
    expect(count('az')).toBe(5);
    expect(count('category')).toBe(5);
    expect(count('brand')).toBe(5);
  });

  it('0 in stock is left out unless includeZero; inactive with 0 never', () => {
    const list = [
      unit({ product_name: 'Empty live', site_stock: 0, in_stock: false }),
      unit({ product_name: 'Empty hidden', site_stock: 0, in_stock: false, is_active: false }),
      unit({ product_name: 'Hidden with stock', site_stock: 2, is_active: false }),
    ];
    const off = buildStockSheetGroups(list, false, 'az', labels)[0].rows.map((r) => r.name);
    expect(off).toEqual(['Hidden with stock']);
    const on = buildStockSheetGroups(list, true, 'az', labels)[0].rows;
    expect(on.map((r) => r.name)).toEqual(['Empty live', 'Hidden with stock']);
    expect(on[0].qty).toBe(0);
  });

  it('site_stock null with lots gives whole packs', () => {
    const u = unit({ site_stock: null, lot_rows: 2, lot_pieces_left: 37, pack_size: 12, stock_unit: 'pcs' });
    expect(stockQty(u)).toBe(3);
    const row = buildStockSheetGroups([u], false, 'az', labels)[0].rows[0];
    expect(row.qty).toBe(3);
    expect(row.sub).toBe('37 pcs');
  });

  it('site_stock null and no lots: qty null, listed only when in_stock', () => {
    const yes = unit({ product_name: 'Yes', site_stock: null, lot_rows: 0, lot_pieces_left: 0, in_stock: true });
    const no = unit({ product_name: 'No', site_stock: null, lot_rows: 0, lot_pieces_left: 0, in_stock: false, is_active: false });
    expect(stockQty(yes)).toBeNull();
    const rows = buildStockSheetGroups([yes, no], false, 'az', labels)[0].rows;
    expect(rows.map((r) => r.name)).toEqual(['Yes']);
    expect(rows[0].qty).toBeNull();
  });

  it('a pack product with 0 pieces left has no small text; with pieces it keeps it', () => {
    const empty = unit({ product_name: 'Empty pack', site_stock: 0, in_stock: false, lot_rows: 1, lot_pieces_left: 0, pack_size: 30, stock_unit: 'tab' });
    expect(buildStockSheetGroups([empty], true, 'az', labels)[0].rows[0].sub).toBeNull();
    const some = unit({ product_name: 'Some pack', site_stock: 1, lot_rows: 1, lot_pieces_left: 45, pack_size: 30, stock_unit: 'tab' });
    expect(buildStockSheetGroups([some], false, 'az', labels)[0].rows[0].sub).toBe('45 tab');
  });

  it('pack size 1 has no small text', () => {
    expect(buildStockSheetGroups([unit({})], false, 'az', labels)[0].rows[0].sub).toBeNull();
  });

  it('an empty list gives no groups', () => {
    expect(buildStockSheetGroups([], false, 'az', labels)).toEqual([]);
  });

  it('never carries the SKU, price or cost', () => {
    for (const mode of ['az', 'category', 'brand'] as const) {
      const text = JSON.stringify(buildStockSheetGroups(units, true, mode, labels));
      expect(text).not.toContain('SKU-SECRET');
      expect(text).not.toMatch(/S-\d/);
      expect(text).not.toContain('1200');
      expect(text).not.toContain('800');
    }
  });
});
