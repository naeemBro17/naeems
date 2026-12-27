import type { PdfText } from '../lib/kaarbar/oldSales';

/**
 * Fix 153: made-up Kaarbar expense reports and supplier invoices with the
 * same layout as the real PDFs (text pieces at the same x / y). Fake shop
 * name, fake client, fake phone number. The unit tests read the pieces
 * directly; the screen tests turn the same pieces into a real PDF
 * (makeFixturePdf) and pick it in the file box.
 */

export interface Piece {
  str: string;
  x: number;
  y: number;
  size: number;
  page: number;
}

/** The pieces as pdf.js gives them (width estimated from the font size). */
export function asPdfText(pieces: readonly Piece[]): PdfText[] {
  return pieces.map((p) => ({ str: p.str, x: p.x, y: p.y, w: p.str.length * p.size * 0.5, h: p.size, page: p.page }));
}

/* ------------------------------------------------------ expense report */

export interface FixtureExpense {
  date: string;
  bill: number;
  /** Name as Kaarbar wraps it: one entry per printed line. */
  name: string[];
  amount: string;
}

/** The 11 rows of the sample report (newest first, names wrapped as printed). */
export const SAMPLE_EXPENSES: FixtureExpense[] = [
  { date: '01 Jan 2027', bill: 112, name: ['Salaries Expense'], amount: 'Tk. 4,400' },
  { date: '01 Jan 2027', bill: 111, name: ['Subscriptions (Ai / Services)', 'Expense'], amount: 'Tk. 2,600' },
  { date: '25 Dec 2026', bill: 110, name: ['Bank Fees Expense'], amount: 'Tk. 500' },
  { date: '19 Dec 2026', bill: 109, name: ['Salaries Expense'], amount: 'Tk. 4,000' },
  { date: '18 Dec 2026', bill: 108, name: ['Customers Gifts /', 'Disbursement / Offer', 'Expense'], amount: 'Tk. 1,300' },
  { date: '15 Dec 2026', bill: 107, name: ['Materials Expense'], amount: 'Tk. 650' },
  { date: '15 Dec 2026', bill: 106, name: ['Subscriptions (Ai / Services)', 'Expense'], amount: 'Tk. 2,600' },
  { date: '12 Dec 2026', bill: 105, name: ['Materials Expense'], amount: 'Tk. 350' },
  { date: '12 Dec 2026', bill: 104, name: ['Salaries Expense'], amount: 'Tk. 2,500' },
  { date: '09 Dec 2026', bill: 103, name: ['Subscriptions (Ai / Services)', 'Expense'], amount: 'Tk. 2,500' },
  { date: '04 Dec 2026', bill: 102, name: ['Materials Expense'], amount: 'Tk. 1,160' },
];

export interface ExpenseReportOptions {
  type?: string;
  total?: string;
  count?: number;
  /** Rows per page; the title block and the table header repeat on each page. */
  perPage?: number;
}

const COL = { date: 30.5, type: 109.6, name: 213.0, total: 340.8, paid: 419.9, balance: 498.9 };

function titleBlock(page: number, o: Required<Omit<ExpenseReportOptions, 'perPage'>>): Piece[] {
  return [
    { str: 'Test Skin Shop', x: 78.5, y: 810.4, size: 18, page },
    { str: '01700000000', x: 78.5, y: 790.2, size: 10.5, page },
    { str: 'All Transactions Report', x: 32.0, y: 744.4, size: 12, page },
    { str: 'From:', x: 32.7, y: 728.7, size: 9, page },
    { str: '01 Dec 2026', x: 65.9, y: 728.7, size: 9, page },
    { str: 'To:', x: 32.7, y: 715.9, size: 9, page },
    { str: '31 Jan 2027', x: 65.9, y: 715.9, size: 9, page },
    { str: 'Type:', x: 451.2, y: 746.7, size: 9, page },
    { str: o.type, x: 526.5, y: 746.7, size: 9, page },
    { str: 'Total Amount', x: 451.2, y: 733.9, size: 9, page },
    { str: o.total, x: 516.5, y: 733.9, size: 9, page },
    { str: `Total Transactions : ${o.count}`, x: 24.5, y: 675.4, size: 8.2, page },
    { str: 'Report Generated on: 27 Dec 2026 • 4:13 PM', x: 395.4, y: 675.4, size: 8.2, page },
  ];
}

function tableHeader(page: number, y: number): Piece[] {
  return [
    { str: 'Date', x: COL.date, y, size: 9, page },
    { str: 'Txn. Type', x: COL.type, y, size: 9, page },
    { str: 'Name', x: COL.name, y, size: 9, page },
    { str: 'Total Amount', x: COL.total, y, size: 9, page },
    { str: 'Rec/Paid Amt', x: COL.paid, y, size: 9, page },
    { str: 'Balance', x: COL.balance, y, size: 9, page },
  ];
}

export function expenseReportPieces(rows: readonly FixtureExpense[] = SAMPLE_EXPENSES, options: ExpenseReportOptions = {}): Piece[] {
  const o = { type: options.type ?? 'Expense', total: options.total ?? 'Tk. 22,560', count: options.count ?? rows.length };
  const perPage = options.perPage ?? 20;
  const out: Piece[] = [];
  let page = 0;
  let y = 0;
  rows.forEach((r, i) => {
    if (i % perPage === 0) {
      page += 1;
      out.push(...titleBlock(page, o), ...tableHeader(page, 652.9));
      y = 628.9;
    }
    out.push(
      { str: r.date, x: COL.date, y, size: 9, page },
      { str: `Expense #${r.bill}`, x: COL.type, y, size: 9, page },
      { str: r.amount, x: COL.total, y, size: 9, page },
      { str: r.amount, x: COL.paid, y, size: 9, page },
      { str: '--', x: COL.balance, y, size: 9, page }
    );
    r.name.forEach((line, k) => out.push({ str: line, x: COL.name, y: y - k * 11.2, size: 9, page }));
    y -= 24 + (r.name.length - 1) * 11.2;
  });
  return out;
}

/* ----------------------------------------------------- supplier invoice */

export interface FixtureInvoiceLine {
  /** Name as printed: one entry per line. */
  name: string[];
  qty: string;
  unitPrice: string;
  total: string;
}

export const SAMPLE_INVOICE_LINES: FixtureInvoiceLine[] = [
  { name: ['Cerave hydrating facial cleanser for normal to dry', 'skin 87ml'], qty: '1', unitPrice: '900.00', total: '900.00' },
  { name: ['celimax The Vita A Retinal Shot Tightening', 'Booster 15ml'], qty: '1', unitPrice: '1100.00', total: '1100.00' },
  { name: ['Dr. Althea 345 Relief Cream 15ml'], qty: '1', unitPrice: '740.00', total: '740.00' },
  { name: ['Anua Azelaic Acid 10 Hyaluron Redness Soothing', 'Serum 10ml'], qty: '1', unitPrice: '660.00', total: '660.00' },
];

export interface InvoiceOptions {
  lines?: FixtureInvoiceLine[];
  invoiceNo?: string;
  date?: string;
  company?: string;
  discount?: string;
  shipping?: string;
  grandTotal?: string;
}

export function invoicePieces(options: InvoiceOptions = {}): Piece[] {
  const lines = options.lines ?? SAMPLE_INVOICE_LINES;
  const page = 1;
  const out: Piece[] = [
    { str: 'Quotation Invoice', x: 396.9, y: 763.9, size: 18, page },
    { str: `Invoice #: ${options.invoiceNo ?? 'quo-467-261221'}`, x: 445.7, y: 742.2, size: 9, page },
    { str: `Date: ${options.date ?? '2026-12-21 03:47'}`, x: 457.7, y: 722.7, size: 9, page },
    { str: 'Client Information', x: 42.5, y: 670.2, size: 10.5, page },
    { str: 'Name: Test Client', x: 42.5, y: 649.2, size: 9, page },
    { str: 'Phone: 01700000000', x: 42.5, y: 637.2, size: 9, page },
    { str: 'Address: Test Road, Dhaka', x: 42.5, y: 625.2, size: 9, page },
    { str: 'Company Information', x: 443.9, y: 670.2, size: 10.5, page },
    { str: 'Company Name:', x: 398.1, y: 649.2, size: 9, page },
    { str: options.company ?? 'YesStyle Bangladesh', x: 468.0, y: 649.2, size: 9, page },
    { str: 'Address:', x: 450.2, y: 637.2, size: 9, page },
    { str: 'Test Area', x: 488.2, y: 637.2, size: 9, page },
    { str: 'Email:', x: 403.0, y: 625.2, size: 9, page },
    { str: 'shop@example.com', x: 430.5, y: 625.2, size: 9, page },
    { str: 'Phone:', x: 449.6, y: 613.2, size: 9, page },
    { str: '+880 1700000000', x: 480.6, y: 613.2, size: 9, page },
    { str: 'Products', x: 42.5, y: 575.7, size: 10.5, page },
    { str: 'Product Name', x: 50.8, y: 546.4, size: 9, page },
    { str: 'Qty', x: 265.5, y: 546.4, size: 9, page },
    { str: 'Unit Price', x: 348.7, y: 546.4, size: 9, page },
    { str: 'Total', x: 454.5, y: 546.4, size: 9, page },
  ];
  let y = 520.2;
  for (const l of lines) {
    l.name.forEach((n, k) => out.push({ str: n, x: 50.8, y: y - k * 10.5, size: 9, page }));
    out.push(
      { str: l.qty, x: 265.5, y, size: 9, page },
      { str: l.unitPrice, x: 348.7, y, size: 9, page },
      { str: l.total, x: 454.5, y, size: 9, page }
    );
    y -= 26.3 + (l.name.length - 1) * 10.5;
  }
  const s = y - 30;
  out.push(
    { str: 'Summary', x: 52.3, y: s, size: 12, page },
    { str: 'Discount:', x: 52.3, y: s - 17.3, size: 9, page },
    { str: options.discount ?? '0%', x: 96.3, y: s - 17.3, size: 9, page },
    { str: 'Shipping Cost:', x: 52.3, y: s - 32.3, size: 9, page },
    { str: options.shipping ?? '0', x: 118.8, y: s - 32.3, size: 9, page },
    { str: 'Total', x: 515.2, y: s, size: 12, page },
    { str: 'Grand Total:', x: 467.6, y: s - 17.3, size: 9, page },
    { str: options.grandTotal ?? '3400', x: 523.0, y: s - 17.3, size: 9, page },
    { str: 'Status:', x: 466.5, y: s - 32.3, size: 9, page },
    { str: 'Completed', x: 499.5, y: s - 32.3, size: 9, page },
    { str: 'Notes', x: 42.5, y: s - 73, size: 12, page },
    { str: '© 2026 - YesStyle Bangladesh. All rights reserved.', x: 197.2, y: s - 113, size: 9, page }
  );
  return out;
}
