import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, type PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildStockSheetPdf,
  NAME_W,
  planRowText,
  type StockSheetFonts,
  type StockSheetGroup,
  type StockSheetRow,
} from './stockSheetPdf';
import { INVOICE_FONT_FILES } from '../invoice/invoiceFonts';

const FONT_DIR = join(process.cwd(), 'public', 'fonts', 'invoice');
const read = (file: string) => new Uint8Array(readFileSync(join(FONT_DIR, file)));
const fonts: StockSheetFonts = {
  regular: read(INVOICE_FONT_FILES.latin.regular),
  semibold: read(INVOICE_FONT_FILES.latin.semibold),
  bold: read(INVOICE_FONT_FILES.latin.bold),
};

const PAGE_BOTTOM_TEXT = 22;

interface Piece {
  page: number;
  text: string;
  x: number;
  y: number;
}

/** Every text piece in the PDF with its page and position. */
async function pieces(bytes: Uint8Array): Promise<Piece[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const out: Piece[] = [];
  try {
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      for (const item of content.items) {
        if ('str' in item && item.str.trim() !== '') out.push({ page, text: item.str, x: item.transform[4], y: item.transform[5] });
      }
    }
  } finally {
    await pdf.cleanup();
  }
  return out;
}

const row = (i: number, over: Partial<StockSheetRow> = {}): StockSheetRow => ({
  name: `Item ${String(i).padStart(3, '0')}`,
  option: null,
  qty: i,
  sub: null,
  ...over,
});

const make = (groups: StockSheetGroup[]) => buildStockSheetPdf({ groups, stamp: '28 Dec 2026, 9:40 PM' }, fonts);

describe('buildStockSheetPdf', () => {
  it('makes a one-page PDF for 5 rows', async () => {
    const made = await make([{ title: null, rows: [1, 2, 3, 4, 5].map((i) => row(i)) }]);
    expect(new TextDecoder().decode(made.bytes.slice(0, 4))).toBe('%PDF');
    expect(made.pageCount).toBe(1);
    const text = (await pieces(made.bytes)).map((p) => p.text);
    expect(text).toContain('Stock sheet');
    expect(text).toContain('COUNTED');
    expect(text).toContain('Item 003');
    expect(text.some((t) => t.includes('5 items') && t.includes('15 in stock'))).toBe(true);
  });

  it('150 rows go over several pages and no row is cut at a page edge', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => row(i + 1, i % 7 === 0 ? { sub: `${(i + 1) * 6} pcs` } : {}));
    const made = await make([{ title: null, rows }]);
    expect(made.pageCount).toBeGreaterThan(1);
    const all = await pieces(made.bytes);
    const names = all.filter((p) => /^Item \d{3}$/.test(p.text));
    expect(names).toHaveLength(150);
    for (const name of names) {
      // The row's number is on the same page, near the same height, and
      // the whole row is above the page number line.
      const qty = all.find((p) => p.page === name.page && p.text === String(Number(name.text.slice(5))) && Math.abs(p.y - name.y) < 12);
      expect(qty, name.text).toBeDefined();
      expect(name.y).toBeGreaterThan(PAGE_BOTTOM_TEXT + 30);
    }
    for (let p = 1; p <= made.pageCount; p++) {
      expect(all.some((t) => t.page === p && t.text === `Page ${p} of ${made.pageCount}`)).toBe(true);
      expect(all.some((t) => t.page === p && t.text === 'COUNTED')).toBe(true);
    }
  });

  it('a group title is never alone at the bottom of a page', async () => {
    // 21 short rows end page 1 where the next title would still fit but no
    // row could follow it: the title must move to page 2.
    const first: StockSheetGroup = { title: 'Alpha', rows: Array.from({ length: 21 }, (_, i) => row(i + 1)) };
    const second: StockSheetGroup = { title: 'Beta', rows: [row(22), row(23)] };
    const made = await make([first, second]);
    const all = await pieces(made.bytes);
    const beta = all.find((p) => p.text === 'BETA');
    expect(beta?.page).toBe(2);
    expect(all.find((p) => p.text === 'Item 021')?.page).toBe(1);
  });

  it('every title has a row under it on the same page, for many group sizes', async () => {
    const groups: StockSheetGroup[] = [];
    let n = 0;
    for (let g = 0; g < 30; g++) {
      const size = 1 + ((g * 7) % 6);
      groups.push({ title: `Group ${String(g).padStart(2, '0')}`, rows: Array.from({ length: size }, () => row(++n)) });
    }
    const made = await make(groups);
    const all = await pieces(made.bytes);
    for (let g = 0; g < 30; g++) {
      const title = all.find((p) => p.text === `GROUP ${String(g).padStart(2, '0')}`);
      expect(title).toBeDefined();
      if (!title) continue;
      const under = all.some((p) => p.page === title.page && /^Item \d{3}$/.test(p.text) && p.y < title.y);
      expect(under, title.text).toBe(true);
    }
  });

  it('a 150-character name does not throw and wraps', async () => {
    const long = 'Very Long Australian Skincare Product Name With Many Words '.repeat(3).slice(0, 150).trim();
    const made = await make([{ title: null, rows: [row(1, { name: long, option: 'Large pump bottle 500 ml' })] }]);
    expect(made.pageCount).toBe(1);
    const lines = (await pieces(made.bytes)).filter((p) => long.includes(p.text) && p.text.length > 5);
    expect(lines.length).toBeGreaterThan(1);
  });

  it('a name with a long option puts the option under the name', async () => {
    const made = await make([
      { title: null, rows: [row(1, { name: 'Short', option: '50 ml' }), row(2, { name: 'Hydrating Daily Facial Moisturiser', option: 'Sensitive skin family pack 3 x 250 ml' })] },
    ]);
    const all = await pieces(made.bytes);
    const at = (t: string) => all.find((p) => p.text === t);
    const shortName = at('Short');
    const shortOpt = at('50 ml');
    expect(shortName && shortOpt && Math.abs(shortName.y - shortOpt.y) < 1).toBe(true);
    expect(shortOpt && shortName && shortOpt.x > shortName.x).toBe(true);
    const longName = at('Hydrating Daily Facial Moisturiser');
    const longOpt = at('Sensitive skin family pack 3 x 250 ml');
    expect(longName && longOpt && longOpt.y < longName.y - 5).toBe(true);
  });
});

// Fix 158: real long names from the shop that ran over the IN STOCK number.
const LONG_NAMES = [
  'Schick Hydro Silk Schick Silk Touch-Up Multipurpose Exfoliating Face Razor And Eyebrow Shaper With Precision Cover, 3 Count',
  'The Ordinary Natural Moisturizing Factors + Beta Glucan (Oily to Combination, Acne Prone, Sensitive)',
  'The Ordinary Natural Moisturizing Factors + PhytoCeramides (Dry, Dehydrated, Compromised Skin Barrier)',
  'Cancer Council  Sport Dry Touch Sunscreen SPF50+ With Drymove Technology',
  'MCoBeauty Fragrance Mist Hair & Body Salted Caramel & Pistachio 90mL',
  'OMI Brotherhood Sun Bears Active Protect Milk Sunscreen SPF 50+ PA++++ 30g',
  'COSRX Low pH Good Morning Gel Face Cleanser, Gentle Face Wash 150 ml',
];

describe('planRowText', () => {
  let semibold: PDFFont;
  let regular: PDFFont;
  const width = (line: string) => semibold.widthOfTextAtSize(line, 10);
  const plan = (over: Partial<StockSheetRow>) => planRowText(row(1, over), semibold, regular);

  beforeAll(async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    semibold = await doc.embedFont(fonts.semibold, { subset: true });
    regular = await doc.embedFont(fonts.regular, { subset: true });
  });

  it.each(LONG_NAMES)('a long name with no option wraps inside the name column: %s', (name) => {
    const { nameLines } = plan({ name });
    expect(nameLines.length).toBeGreaterThan(1);
    for (const line of nameLines) expect(width(line), line).toBeLessThanOrEqual(NAME_W);
    expect(nameLines.join(' ')).toBe(name.split(/\s+/).join(' '));
  });

  it('a short name with no option: one line', () => {
    expect(plan({ name: 'QV Cream' })).toEqual({ nameLines: ['QV Cream'], optionOnSameLine: true });
  });

  it('a name that fits with a short option shares the line; one that fits only alone does not', () => {
    expect(plan({ name: 'QV Cream', option: '100 g' })).toEqual({ nameLines: ['QV Cream'], optionOnSameLine: true });
    let name = 'Hydrating Daily';
    while (width(`${name} Word`) <= NAME_W) name = `${name} Word`;
    const fitsAlone = plan({ name, option: 'Family pack 3 x 250 ml' });
    expect(fitsAlone.nameLines).toEqual([name]);
    expect(fitsAlone.optionOnSameLine).toBe(false);
  });

  it('a name longer than the column with an option: several lines, option under them', () => {
    const result = plan({ name: LONG_NAMES[1], option: 'AU 30 ml' });
    expect(result.nameLines.length).toBeGreaterThan(1);
    expect(result.optionOnSameLine).toBe(false);
  });

  it('one 90-character word with no spaces is cut to fit', () => {
    const word = 'Superlongproductnamewithoutanyspaces'.repeat(3).slice(0, 90);
    const { nameLines } = plan({ name: word });
    expect(nameLines.length).toBeGreaterThan(1);
    for (const line of nameLines) expect(width(line)).toBeLessThanOrEqual(NAME_W);
    expect(nameLines.join('')).toBe(word);
  });

  it('a whole PDF with the long names builds', async () => {
    const rows = [
      ...LONG_NAMES.map((name, i) => row(i + 1, { name })),
      row(8, { name: 'x'.repeat(90) }),
      row(9, { name: LONG_NAMES[1], option: 'AU 30 ml', sub: '36 pcs' }),
    ];
    const made = await make([{ title: null, rows }]);
    expect(new TextDecoder().decode(made.bytes.slice(0, 4))).toBe('%PDF');
    expect(made.pageCount).toBeGreaterThanOrEqual(1);
  });
});
