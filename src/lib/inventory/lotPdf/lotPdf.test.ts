import { describe, expect, it } from 'vitest';
import { SAMPLE_INVOICE_LINES, asPdfText, invoicePieces } from '../../../test/fix153Layout';
import type { StockUnit } from '../types';
import { UNKNOWN_LAYOUT, readInvoice } from './invoice';
import { MAX_SUGGESTIONS, aliasKey, normaliseName, suggestUnits, supplierKey, unitLabel } from './matching';

/* Fix 153: a supplier invoice PDF → lot lines, and which shop products
   each line most likely is. Made-up invoice with the real YesStyle layout. */

const TODAY = '2026-12-27';

describe('readInvoice (YesStyle Bangladesh quotation)', () => {
  it('reads supplier, invoice number, date and the 4 lines (wrapped names joined); Grand Total 3400', () => {
    const { invoice, error } = readInvoice(asPdfText(invoicePieces()), TODAY);
    expect(error).toBeNull();
    expect(invoice).toMatchObject({
      templateId: 'yesstyle-bd-quotation',
      supplierName: 'YesStyle Bangladesh',
      supplierCountry: 'Bangladesh',
      currency: 'BDT',
      invoiceNo: 'quo-467-261221',
      date: '2026-12-21',
      discountPercent: 0,
      shipping: 0,
      grandTotal: 3400,
    });
    expect(invoice?.lines).toEqual([
      { name: 'Cerave hydrating facial cleanser for normal to dry skin 87ml', qty: 1, unitPrice: 900, total: 900 },
      { name: 'celimax The Vita A Retinal Shot Tightening Booster 15ml', qty: 1, unitPrice: 1100, total: 1100 },
      { name: 'Dr. Althea 345 Relief Cream 15ml', qty: 1, unitPrice: 740, total: 740 },
      { name: 'Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 10ml', qty: 1, unitPrice: 660, total: 660 },
    ]);
  });

  it('a Grand Total that does not match the lines is refused', () => {
    const r = readInvoice(asPdfText(invoicePieces({ grandTotal: '3500' })), TODAY);
    expect(r.invoice).toBeNull();
    expect(r.error).toMatch(/Grand Total is ৳3,500\. Nothing was added\.$/);
  });

  it('a line whose qty x price is not its total is refused', () => {
    const lines = [{ ...SAMPLE_INVOICE_LINES[0], qty: '2' }, ...SAMPLE_INVOICE_LINES.slice(1)];
    const r = readInvoice(asPdfText(invoicePieces({ lines })), TODAY);
    expect(r.invoice).toBeNull();
    expect(r.error).toMatch(/^Line 1 .*: 2 x ৳900 is not ৳900\./);
  });

  it('a quantity that is not a whole number above 0 is refused', () => {
    const lines = [{ ...SAMPLE_INVOICE_LINES[0], qty: '0', total: '0.00' }, ...SAMPLE_INVOICE_LINES.slice(1)];
    const r = readInvoice(asPdfText(invoicePieces({ lines, grandTotal: '2500' })), TODAY);
    expect(r.error).toMatch(/quantity is not a whole number above 0/);
  });

  it('a discount and shipping are checked against the Grand Total and kept for the "add it by hand" note', () => {
    const r = readInvoice(asPdfText(invoicePieces({ discount: '10%', shipping: '60', grandTotal: '3120' })), TODAY);
    expect(r.error).toBeNull();
    expect(r.invoice).toMatchObject({ discountPercent: 10, shipping: 60, grandTotal: 3120 });
  });

  it('an invoice dated in the future is refused', () => {
    const r = readInvoice(asPdfText(invoicePieces({ date: '2027-01-05 10:00' })), TODAY);
    expect(r.error).toMatch(/in the future/);
  });

  it('an unknown layout changes nothing', () => {
    const pieces = asPdfText(invoicePieces({ company: 'Some Other Shop' })).filter((p) => !/yesstyle/i.test(p.str));
    expect(readInvoice(pieces, TODAY)).toEqual({ invoice: null, error: UNKNOWN_LAYOUT });
  });
});

function unit(id: string, product: string, option: string | null): StockUnit {
  return {
    product_id: id,
    variant_id: option ? `${id}-${option}` : null,
    sku: id,
    product_name: product,
    option_label: option,
    is_active: true,
    weight_grams: null,
    weight_source: null,
    site_stock: 5,
    in_stock: true,
    selling_price: 1000,
    lot_pieces_left: 0,
    lot_rows: 0,
    stock_unit: 'pcs',
    pack_size: 1,
    latest_unit_cost: 0,
  };
}

const UNITS: StockUnit[] = [
  unit('cerave-hc', 'CeraVe Hydrating Cleanser', '87 ml'),
  unit('cerave-hc', 'CeraVe Hydrating Cleanser', '236 ml'),
  unit('cerave-hc', 'CeraVe Hydrating Cleanser', '473 ml'),
  unit('cerave-fc', 'CeraVe Foaming Cleanser', '236 ml'),
  unit('cerave-mc', 'CeraVe Moisturising Cream 454g', null),
  unit('celimax-ret', 'Celimax The Vita-A Retinal Shot Tightening Booster 15ml', null),
  unit('celimax-noni', 'Celimax Noni Energy Ampoule 30ml', null),
  unit('althea-345', 'Dr. Althea 345 Relief Cream', '15 ml'),
  unit('althea-345', 'Dr. Althea 345 Relief Cream', '50 ml'),
  unit('althea-147', 'Dr. Althea 147 Barrier Cream 50ml', null),
  unit('anua-aza', 'Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 30ml', null),
  unit('anua-aza-mini', 'Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 10ml', null),
  unit('anua-heart', 'Anua Heartleaf 77% Soothing Toner 250ml', null),
  unit('cosrx-snail', 'COSRX Advanced Snail 96 Mucin Power Essence 100ml', null),
  unit('lrp-serum', 'La Roche-Posay Hyalu B5 Serum 30ml', null),
];

const first = (line: string) => unitLabel(suggestUnits(line, UNITS)[0].unit);

describe('suggestUnits', () => {
  it('normalises: lower case, glued sizes split, ml / g / gm unified, filler words dropped', () => {
    expect(normaliseName('Cerave hydrating facial cleanser for normal to dry skin 87ml')).toEqual({
      words: ['cerave', 'hydrating', 'facial', 'cleanser', 'normal', 'dry', 'skin'],
      sizes: ['87 ml'],
    });
    expect(normaliseName('Dr. Althea Cream 50 GM').sizes).toEqual(['50 g']);
    expect(aliasKey('Dr. Althea 345 Relief Cream 15ml')).toBe('dr althea 345 relief cream 15 ml');
    expect(supplierKey('  YesStyle   Bangladesh ')).toBe('yesstyle bangladesh');
  });

  it('the four sample lines rank the right unit first', () => {
    expect(first('Cerave hydrating facial cleanser for normal to dry skin 87ml')).toBe('CeraVe Hydrating Cleanser · 87 ml');
    expect(first('celimax The Vita A Retinal Shot Tightening Booster 15ml')).toBe('Celimax The Vita-A Retinal Shot Tightening Booster 15ml');
    expect(first('Dr. Althea 345 Relief Cream 15ml')).toBe('Dr. Althea 345 Relief Cream · 15 ml');
    expect(first('Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 10ml')).toBe('Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 10ml');
  });

  it('a different size ranks far below: the 236 ml and 473 ml bottles come after the 87 ml one, below other products', () => {
    const list = suggestUnits('Cerave hydrating facial cleanser for normal to dry skin 87ml', UNITS);
    const at = (option: string) => list.findIndex((s) => s.unit.option_label === option && s.unit.product_id === 'cerave-hc');
    expect(at('87 ml')).toBe(0);
    for (const s of list.filter((x) => x.unit.option_label === '236 ml' || x.unit.option_label === '473 ml')) {
      expect(s.score).toBeLessThan(list[0].score - 1);
    }
  });

  it('allows a one-letter typo in a long word, never more than 5 suggestions', () => {
    expect(first('Celimx The Vita A Retinol Shot Tightening Booster 15ml')).toBe('Celimax The Vita-A Retinal Shot Tightening Booster 15ml');
    expect(suggestUnits('cream serum cleanser', UNITS).length).toBeLessThanOrEqual(MAX_SUGGESTIONS);
  });

  it('a remembered match comes first and says so', () => {
    const line = 'Dr. Althea 345 Relief Cream 15ml';
    const remembered = new Map([[aliasKey(line), { productId: 'althea-345', variantId: 'althea-345-50 ml' }]]);
    const list = suggestUnits(line, UNITS, remembered);
    expect(list[0]).toMatchObject({ remembered: true });
    expect(unitLabel(list[0].unit)).toBe('Dr. Althea 345 Relief Cream · 50 ml');
  });
});
