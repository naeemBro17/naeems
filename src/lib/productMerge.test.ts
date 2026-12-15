import { describe, expect, it } from 'vitest';
import {
  NO_OPTION,
  duplicateNameKey,
  findDuplicateGroups,
  guessOptionMap,
  looksLikeCopy,
  mergePreviewLine,
  mergeSummaryLines,
  optionMapFor,
  readMergeResult,
} from './productMerge';
import type { Product } from '../types';

let seq = 0;
function product(over: Partial<Product> & { name: string }): Product {
  seq += 1;
  return {
    id: over.id ?? `p${seq}`,
    sku: `SKU${seq}`,
    slug: `p-${seq}`,
    brand: null,
    brand_id: null,
    description: null,
    category_id: null,
    category: null,
    retail_price: 1000,
    offer_price: null,
    wholesale_price: null,
    stock_status: 'in_stock',
    stock_quantity: null,
    note: null,
    how_to_use: null,
    key_ingredients: null,
    youtube_url: null,
    skin_types: null,
    skin_conditions: null,
    region: null,
    size: null,
    combined_from_product_id: null,
    is_featured: false,
    has_wholesale: false,
    image_url: 'https://x.test/a.webp',
    image_urls: ['https://x.test/a.webp'],
    image_urls_thumb: null,
    is_active: true,
    created_at: `2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}Z`,
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

describe('duplicate names (Fix 72.8)', () => {
  it('lower-cases, trims and folds spaces and punctuation', () => {
    expect(duplicateNameKey('  Cerave PM Face Moisturizing Lotion 89ml ')).toBe('cerave pm face moisturizing lotion 89ml');
    expect(duplicateNameKey('CeraVe  PM-Face, Moisturizing   Lotion (89ml)')).toBe('cerave pm face moisturizing lotion 89ml');
    expect(duplicateNameKey('Cerave PM Lotion 89 ml')).not.toBe(duplicateNameKey('Cerave PM Lotion 89ml'));
    expect(duplicateNameKey('ক্রিম ৫০')).toBe('ক্রিম ৫০');
    expect(duplicateNameKey(' -- ')).toBe('');
  });

  it('groups same-name products; the copy with no photo or ৳0 is the one merged', () => {
    const real = product({ name: 'Cerave PM Face Moisturizing Lotion 89ml', retail_price: 3149 });
    const copy = product({ name: 'cerave pm face moisturizing lotion 89ml', retail_price: 0, image_url: null, image_urls: [], is_active: false });
    const other = product({ name: 'CeraVe Facial Moisturising Lotion PM 52mL' });
    const zeroWithPhoto = product({ name: 'Anua Toner', retail_price: 0 });
    const noPhoto = product({ name: 'ANUA  toner', image_url: null, image_urls: [] });
    const groups = findDuplicateGroups([copy, other, real, zeroWithPhoto, noPhoto]);
    expect(groups.map((g) => g.key)).toEqual(['anua toner', 'cerave pm face moisturizing lotion 89ml']);
    expect(groups[1].target.id).toBe(real.id);
    expect(groups[1].sources.map((p) => p.id)).toEqual([copy.id]);
    // A photo outweighs a price: the photo one is kept.
    expect(groups[0].target.id).toBe(zeroWithPhoto.id);
    expect(looksLikeCopy(copy)).toBe(true);
    expect(looksLikeCopy(real)).toBe(false);
  });

  it('three of the same name: one kept, two to merge; a blank name never groups', () => {
    const a = product({ name: 'Toner' });
    const b = product({ name: 'toner', image_url: null, image_urls: [] });
    const c = product({ name: 'TONER!', retail_price: 0, image_url: null, image_urls: [] });
    const blank1 = product({ name: '...' });
    const blank2 = product({ name: '!!' });
    const groups = findDuplicateGroups([b, c, a, blank1, blank2]);
    expect(groups).toHaveLength(1);
    expect(groups[0].target.id).toBe(a.id);
    expect(groups[0].sources).toHaveLength(2);
    expect(findDuplicateGroups([a])).toEqual([]);
  });

  it('the preview line', () => {
    expect(mergePreviewLine({ order_lines: 3, old_sales: 5, lots: 1, stock: 0, wishlist: 2 }, 'Copy', 'Real')).toBe(
      'This moves 3 order lines, 5 old sales, 1 lot, 0 stock, 2 wishlist saves to Real. Copy will be deleted.'
    );
    expect(mergePreviewLine({ order_lines: 1, old_sales: 1, lots: 0, stock: 4, wishlist: 1 }, 'Copy', 'Real')).toBe(
      'This moves 1 order line, 1 old sale, 0 lots, 4 stock, 1 wishlist save to Real. Copy will be deleted.'
    );
  });

  it('options: guessed by size, needed picks, "none" on either side', () => {
    const src = [
      { id: 's1', region: 'AU', size: '30 ml' },
      { id: 's2', region: 'AU', size: '50ml' },
    ];
    const tgt = [
      { id: 't1', region: 'AU', size: '30ml' },
      { id: 't2', region: 'USA', size: '50 ml' },
    ];
    expect(guessOptionMap(src, tgt)).toEqual({ s1: 't1', s2: 't2' });
    expect(guessOptionMap(src, [{ id: 't9', region: 'AU', size: 'Twin' }])).toEqual({ s1: 't9', s2: 't9' });
    expect(guessOptionMap(src, [...tgt, { id: 't9', region: 'AU', size: 'Twin' }]).s2).toBe('t2');
    expect(optionMapFor(src, tgt, { s1: 't1' })).toBeNull();
    expect(optionMapFor(src, tgt, { s1: 't1', s2: 't2' })).toEqual({ s1: 't1', s2: 't2' });
    expect(optionMapFor(src, tgt, { s1: 't1', s2: 'nope' })).toBeNull();
    expect(optionMapFor(src, [], {})).toEqual({ s1: NO_OPTION, s2: NO_OPTION });
    expect(optionMapFor([], tgt, {})).toBeNull();
    expect(optionMapFor([], tgt, { [NO_OPTION]: 't2' })).toEqual({ [NO_OPTION]: 't2' });
    expect(optionMapFor([], [], {})).toEqual({});
  });
});

describe('Fix 93: what a merge moved', () => {
  it('reads the database answer, with filled lines and photos', () => {
    const result = readMergeResult({
      moved: { order_items: 1, lot_items: 0, old_sales: 0, wishlist_items: 0, photos: 7, shortfall_units_filled: 1 },
      stock: [],
      filled: [{ order_number: 'NM-10196', units: 1, lot: 'L-028' }],
    });
    expect(result).toEqual({
      order_lines: 1,
      lot_lines: 0,
      old_sales: 0,
      wishlist: 0,
      photos: 7,
      units_filled: 1,
      filled: [{ order_number: 'NM-10196', units: 1, lot: 'L-028' }],
    });
    expect(mergeSummaryLines(result)).toEqual([
      'Moved 1 order line, 0 lot lines, 0 old sales, 0 wishlist saves.',
      'Added 7 photos.',
      'NM-10196: 1 unit sold without stock, now taken from L-028.',
    ]);
  });

  it('an older answer (no photos, nothing filled) reads as zeros', () => {
    const result = readMergeResult({ moved: {}, stock: [] });
    expect(result.photos).toBe(0);
    expect(result.filled).toEqual([]);
    expect(mergeSummaryLines(result)).toEqual([
      'Moved 0 order lines, 0 lot lines, 0 old sales, 0 wishlist saves.',
      'No photos to add.',
    ]);
  });

  it('a missing or broken answer never throws', () => {
    expect(readMergeResult(null).order_lines).toBe(0);
    expect(readMergeResult({ moved: [], filled: 'x' }).filled).toEqual([]);
    expect(mergeSummaryLines(readMergeResult({ filled: [{ order_number: 'NM-1', units: 2 }] }))[2]).toBe(
      'NM-1: 2 units sold without stock, now taken from a lot.'
    );
  });
});
