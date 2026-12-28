import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

// Fix 157: the Stock sheet. One plain A4 list of everything in stock:
// product, the number the shop shows, and an empty box to write the shelf
// count in. Near-black on white, so it prints well in black and white.
// No orange. No SKU, no prices, no costs.

export interface StockSheetRow {
  /** Product name. */
  name: string;
  /** Option / size, or null. */
  option: string | null;
  /** The number the shop shows (whole packs), or null when the shop only knows in / out of stock. */
  qty: number | null;
  /** Small grey text under the number, e.g. "36 pcs", or null. */
  sub: string | null;
}

export interface StockSheetGroup {
  /** The group's title (category or brand), or null for one plain A to Z list. */
  title: string | null;
  rows: StockSheetRow[];
}

export interface StockSheetInput {
  groups: StockSheetGroup[];
  /** "28 Dec 2026, 9:40 PM" */
  stamp: string;
}

export interface StockSheetFonts {
  regular: Uint8Array;
  semibold: Uint8Array;
  bold: Uint8Array;
}

export interface StockSheetPdf {
  bytes: Uint8Array;
  pageCount: number;
}

const A4 = { w: 595.28, h: 841.89 };
const M = 36;
const RIGHT = A4.w - M;
const INK = rgb(0.1, 0.1, 0.11);
const GREY = rgb(0.45, 0.45, 0.47);
const LINE = rgb(0.86, 0.86, 0.88);
const BAND = rgb(0.95, 0.95, 0.96);
const BAND_H = 20;
const COUNT_X = 424;
const QTY_RIGHT = 396;
export const NAME_W = QTY_RIGHT - M - 64;
const GAP = 8;

/** Cut one very long word into pieces that each fit the width. */
function breakWord(word: string, font: PDFFont, size: number, width: number): string[] {
  const pieces: string[] = [];
  let piece = '';
  for (const char of word) {
    if (piece !== '' && font.widthOfTextAtSize(piece + char, size) > width) {
      pieces.push(piece);
      piece = char;
    } else {
      piece += char;
    }
  }
  if (piece) pieces.push(piece);
  return pieces;
}

export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const parts = font.widthOfTextAtSize(word, size) > width ? breakWord(word, font, size, width) : [word];
    for (const part of parts) {
      const next = line ? `${line} ${part}` : part;
      if (line === '' || font.widthOfTextAtSize(next, size) <= width) {
        line = next;
      } else {
        lines.push(line);
        line = part;
      }
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

export interface RowText {
  /** The product name, wrapped to fit the name column. */
  nameLines: string[];
  /** true: the option sits after the name on the same line. false: under the name. */
  optionOnSameLine: boolean;
}

/** How a row's text is laid out. Every name line fits the name column. */
export function planRowText(row: StockSheetRow, semibold: PDFFont, regular: PDFFont): RowText {
  const nameWidth = semibold.widthOfTextAtSize(row.name, 10);
  if (nameWidth > NAME_W) {
    return { nameLines: wrap(row.name, semibold, 10, NAME_W), optionOnSameLine: false };
  }
  if (!row.option) return { nameLines: [row.name], optionOnSameLine: true };
  const fitsTogether = nameWidth + GAP + regular.widthOfTextAtSize(row.option, 9) <= NAME_W;
  return { nameLines: [row.name], optionOnSameLine: fitsTogether };
}

export async function buildStockSheetPdf(input: StockSheetInput, fonts: StockSheetFonts): Promise<StockSheetPdf> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(fonts.regular, { subset: true });
  const semibold = await doc.embedFont(fonts.semibold, { subset: true });
  const bold = await doc.embedFont(fonts.bold, { subset: true });
  doc.setTitle('Stock sheet');

  const itemCount = input.groups.reduce((n, g) => n + g.rows.length, 0);
  const units = input.groups.reduce((n, g) => n + g.rows.reduce((m, r) => m + (r.qty ?? 0), 0), 0);

  let page: PDFPage = doc.addPage([A4.w, A4.h]);
  let y = A4.h - M;

  const columnHeads = () => {
    page.drawText('PRODUCT', { x: M, y, size: 7.5, font: bold, color: GREY });
    const inStock = 'IN STOCK';
    page.drawText(inStock, { x: QTY_RIGHT - bold.widthOfTextAtSize(inStock, 7.5), y, size: 7.5, font: bold, color: GREY });
    page.drawText('COUNTED', { x: COUNT_X, y, size: 7.5, font: bold, color: GREY });
    y -= 7;
    page.drawLine({ start: { x: M, y }, end: { x: RIGHT, y }, thickness: 1, color: INK });
  };

  page.drawText('Stock sheet', { x: M, y: y - 22, size: 24, font: bold, color: INK });
  const totalsText = `${itemCount} item${itemCount === 1 ? '' : 's'}   ·   ${units} in stock`;
  page.drawText(totalsText, { x: RIGHT - semibold.widthOfTextAtSize(totalsText, 11), y: y - 20, size: 11, font: semibold, color: INK });
  y -= 42;
  page.drawText(input.stamp, { x: M, y, size: 10, font: regular, color: GREY });
  y -= 28;
  columnHeads();

  const newPage = () => {
    page = doc.addPage([A4.w, A4.h]);
    y = A4.h - M;
    columnHeads();
  };

  for (const group of input.groups) {
    if (group.title !== null) {
      // A title is never left alone at the bottom of a page.
      if (y - BAND_H - 36 < M + 24) newPage();
      y -= 6;
      page.drawRectangle({ x: M, y: y - BAND_H + 6, width: RIGHT - M, height: BAND_H, color: BAND });
      page.drawText(group.title.toUpperCase(), { x: M + 8, y: y - 8, size: 8.5, font: bold, color: INK });
      const count = String(group.rows.length);
      page.drawText(count, { x: RIGHT - 8 - bold.widthOfTextAtSize(count, 8.5), y: y - 8, size: 8.5, font: bold, color: GREY });
      y -= BAND_H + 2;
    }
    for (const row of group.rows) {
      // Name and option share one line when they fit; else the option goes under the name.
      const { nameLines, optionOnSameLine: oneLine } = planRowText(row, semibold, regular);
      const textHeight = nameLines.length * 12.5 + (row.option && !oneLine ? 11 : 0);
      const rowHeight = Math.max(row.sub ? 32 : 28, textHeight + 14);
      if (y - rowHeight < M + 24) newPage();
      const top = y;
      const textTop = top - (rowHeight - textHeight) / 2 - 9.5;
      nameLines.forEach((line, i) => page.drawText(line, { x: M + 2, y: textTop - i * 12.5, size: 10, font: semibold, color: INK }));
      if (row.option) {
        if (oneLine) {
          page.drawText(row.option, { x: M + 2 + semibold.widthOfTextAtSize(row.name, 10) + GAP, y: textTop, size: 9, font: regular, color: GREY });
        } else {
          page.drawText(row.option, { x: M + 2, y: textTop - nameLines.length * 12.5 + 1, size: 9, font: regular, color: GREY });
        }
      }
      const qty = row.qty === null ? '-' : String(row.qty);
      const qtyY = row.sub ? top - rowHeight / 2 - 1 : top - rowHeight / 2 - 4.5;
      page.drawText(qty, { x: QTY_RIGHT - bold.widthOfTextAtSize(qty, 14), y: qtyY, size: 14, font: bold, color: INK });
      if (row.sub) {
        page.drawText(row.sub, { x: QTY_RIGHT - regular.widthOfTextAtSize(row.sub, 7.5), y: qtyY - 10, size: 7.5, font: regular, color: GREY });
      }
      page.drawRectangle({
        x: COUNT_X,
        y: top - rowHeight + 5,
        width: RIGHT - COUNT_X,
        height: rowHeight - 10,
        borderColor: rgb(0.62, 0.62, 0.65),
        borderWidth: 0.8,
      });
      y -= rowHeight;
      page.drawLine({ start: { x: M, y }, end: { x: RIGHT, y }, thickness: 0.5, color: LINE });
    }
  }

  // Page number on every page, now that the page count is known.
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const right = `Page ${i + 1} of ${pages.length}`;
    p.drawText(right, { x: RIGHT - regular.widthOfTextAtSize(right, 8), y: 22, size: 8, font: regular, color: GREY });
  });

  return { bytes: await doc.save(), pageCount: pages.length };
}
