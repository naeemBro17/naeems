// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readExpensePdf } from './kaarbar/expensePdf';
import type { PdfText } from './kaarbar/oldSales';
import { readInvoice } from './inventory/lotPdf/invoice';

/* Fix 153: the readers on Naeem's real PDFs, kept ONLY on his computer
   ("expense_….pdf" and "Nayeem….pdf" next to package.json, in .gitignore —
   they hold a real phone number). Skipped when the files are not there (CI,
   other computers). Only counts and amounts are compared; nothing personal
   is printed. */

const files = readdirSync('.');
const EXPENSE = files.find((f) => /^expense_.*\.pdf$/i.test(f)) ?? '';
const INVOICE = files.find((f) => /^nayeem[ _].*\.pdf$/i.test(f)) ?? '';

async function pieces(file: string): Promise<PdfText[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 });
  const pdf = await task.promise;
  const out: PdfText[] = [];
  try {
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      for (const item of content.items) {
        if (!('str' in item) || item.str.trim() === '') continue;
        const [a, b, , d, x, y] = item.transform as number[];
        out.push({ str: item.str, x, y, w: item.width, h: Math.abs(d) || Math.hypot(a, b) || item.height, page });
      }
    }
  } finally {
    await task.destroy();
  }
  return out;
}

describe.skipIf(EXPENSE === '')('the real Kaarbar expense PDF (local only)', () => {
  it('11 rows, ৳22,560, the same as the report; dates in December 2026 and January 2027', async () => {
    const r = readExpensePdf(await pieces(EXPENSE));
    expect(r.error).toBeNull();
    expect(r.rows).toHaveLength(11);
    expect(r.reportCount).toBe(11);
    expect(r.rows.reduce((s, x) => s + (x.amount ?? 0), 0)).toBe(22560);
    expect([...new Set(r.rows.map((x) => x.date?.slice(0, 7)))].sort()).toEqual(['2026-12', '2027-01']);
    expect(r.rows.every((x) => /^\d+$/.test(x.billNo) && x.type === 'Expense' && x.category.endsWith('Expense'))).toBe(true);
  });
});

describe.skipIf(INVOICE === '')('the real supplier invoice PDF (local only)', () => {
  it('4 lines, Grand Total 3,400, YesStyle Bangladesh', async () => {
    const r = readInvoice(await pieces(INVOICE), '2026-12-27');
    expect(r.error).toBeNull();
    expect(r.invoice?.lines).toHaveLength(4);
    expect(r.invoice?.grandTotal).toBe(3400);
    expect(r.invoice?.lines.reduce((s, l) => s + l.total, 0)).toBe(3400);
    expect(r.invoice?.supplierName).toBe('YesStyle Bangladesh');
  });
});
