import { PDFDocument, rgb, type PDFPage } from 'pdf-lib';
import { loadInvoiceFonts } from './invoice/invoiceOutput';
import { createWriter, type TextOptions, type Writer } from './invoice/renderInvoice';
import type { InvoiceShop } from './invoice/invoiceShop';
import { moneyText } from './money/format';
import type { CustomerPageOrder, StatementLine } from './customerProfileApi';
import { prettyPhone, runningBalances } from './customerBalance';

// Fix 74.1 Part F: one customer's Statement as an A4 PDF — shop name and
// number, the customer and their numbers, the totals, then every order
// oldest first (date, number, total, paid, due, running balance) with its
// items and private note under it. Black on white; Bangla names are drawn
// with the invoice's fonts (shaped). Loaded only when Statement is tapped.

const W = 595.28;
const H = 841.89;
const M = 40;
const R = W - M;
const BOTTOM = H - 48;
const INK = rgb(0.08, 0.08, 0.09);
const GREY = rgb(0.4, 0.4, 0.42);
const LINE = rgb(0.82, 0.82, 0.84);

/** Column right edges (money columns are right-aligned). */
const COL = { date: M, number: M + 72, total: 362, paid: 422, due: 482, bal: R };

export interface StatementInput {
  shop: InvoiceShop;
  customerName: string;
  phones: readonly string[];
  /** Newest first, as the customer page has them. */
  orders: readonly CustomerPageOrder[];
  lines: readonly StatementLine[];
  /** The previous balance still open (Kaarbar days). */
  previousLeft: number;
  now: Date;
}

const isVoid = (status: string) => status === 'cancelled' || status === 'returned';

export interface StatementTotals {
  bought: number;
  received: number;
  toReceive: number;
}

/** Bought = every order that counts; received = what was paid on them;
 *  to receive = what is still due plus the previous balance. */
export function statementTotals(orders: readonly CustomerPageOrder[], previousLeft: number): StatementTotals {
  const counted = orders.filter((o) => !isVoid(o.status));
  const bought = counted.reduce((s, o) => s + (o.total ?? 0), 0);
  const due = counted.reduce((s, o) => s + Math.max(0, o.due ?? 0), 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { bought: round(bought), received: round(bought - due), toReceive: round(due + Math.max(0, previousLeft)) };
}

function dayText(d: Date | string): string {
  return new Date(d).toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' });
}

export function statementFileName(name: string, now: Date): string {
  const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Customer';
  return `Statement - ${safe} - ${dayText(now)}.pdf`;
}

class Pages {
  page: PDFPage;
  y = M;

  constructor(
    private readonly doc: PDFDocument,
    private readonly w: Writer,
    private readonly onNewPage: () => void
  ) {
    this.page = doc.addPage([W, H]);
  }

  /** Room for `height` more points, else a new page (with the column heads). */
  need(height: number): void {
    if (this.y + height <= BOTTOM) return;
    this.page = this.doc.addPage([W, H]);
    this.y = M;
    this.onNewPage();
  }

  text(value: string, x: number, opts: TextOptions): void {
    this.w.draw(this.page, value, x, this.y, { color: INK, ...opts });
  }

  rule(thickness = 0.6): void {
    this.page.drawLine({ start: { x: M, y: H - this.y }, end: { x: R, y: H - this.y }, thickness, color: LINE });
  }
}

export async function buildStatementPdf(input: StatementInput): Promise<Uint8Array> {
  const fonts = await loadInvoiceFonts();
  const doc = await PDFDocument.create();
  const w = await createWriter(doc, fonts);
  const statementDate = dayText(input.now);
  doc.setTitle(`Statement - ${input.customerName}`);
  doc.setAuthor(input.shop.name);

  const heads = () => {
    const opts: TextOptions = { size: 8.5, weight: 'semibold', color: GREY };
    p.text('Date', COL.date, opts);
    p.text('Order', COL.number, opts);
    p.text('Total', COL.total, { ...opts, align: 'right' });
    p.text('Paid', COL.paid, { ...opts, align: 'right' });
    p.text('Due', COL.due, { ...opts, align: 'right' });
    p.text('Balance', COL.bal, { ...opts, align: 'right' });
    p.y += 7;
    p.rule(0.8);
    p.y += 16;
  };
  const p = new Pages(doc, w, () => {
    p.text(`${input.customerName} · Statement of ${statementDate} (continued)`, M, { size: 9, color: GREY });
    p.y += 20;
    heads();
  });

  // Shop
  p.y += 14;
  p.text(input.shop.name, M, { size: 18, weight: 'bold' });
  if (input.shop.phone) p.text(input.shop.phone, R, { size: 10, color: GREY, align: 'right' });
  p.y += 16;
  if (input.shop.city) p.text(input.shop.city, M, { size: 9.5, color: GREY });
  p.y += 22;
  p.rule();
  p.y += 26;

  // Customer
  p.text(input.customerName, M, { size: 15, weight: 'bold' });
  p.text(`Statement of ${statementDate}`, R, { size: 10.5, weight: 'semibold', align: 'right' });
  p.y += 16;
  if (input.phones.length > 0) {
    p.text(input.phones.map(prettyPhone).join(' · '), M, { size: 10, color: GREY });
    p.y += 16;
  }
  p.y += 8;

  // Totals
  const totals = statementTotals(input.orders, input.previousLeft);
  const boxes: [string, number][] = [
    ['Bought', totals.bought],
    ['Received', totals.received],
    ['To receive', totals.toReceive],
  ];
  const boxW = (R - M) / 3;
  boxes.forEach(([label], i) => {
    const x = M + i * boxW;
    p.text(label, x, { size: 9, color: GREY });
  });
  p.y += 18;
  boxes.forEach(([, amount], i) => {
    p.text(moneyText(amount), M + i * boxW, { size: 15, weight: 'bold' });
  });
  p.y += 26;
  heads();

  const oldestFirst = [...input.orders].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const balances = runningBalances(
    input.orders.map((o) => ({ id: o.id, created_at: o.created_at, status: isVoid(o.status) ? 'cancelled' : o.status, due: o.due })),
    input.previousLeft
  );
  const linesByOrder = new Map<string, StatementLine[]>();
  for (const line of input.lines) linesByOrder.set(line.order_id, [...(linesByOrder.get(line.order_id) ?? []), line]);

  const money: TextOptions = { size: 9.5, align: 'right' };
  if (input.previousLeft > 0) {
    p.need(22);
    p.text('—', COL.date, { size: 9.5 });
    p.text('Previous balance', COL.number, { size: 9.5, weight: 'semibold' });
    p.text(moneyText(input.previousLeft), COL.due, money);
    p.text(moneyText(input.previousLeft), COL.bal, { ...money, weight: 'semibold' });
    p.y += 10;
    p.rule(0.4);
    p.y += 16;
  }

  for (const o of oldestFirst) {
    const items = linesByOrder.get(o.id) ?? [];
    const noteLines = o.note ? w.wrap(o.note.replace(/\s+/g, ' '), R - COL.number, { size: 8.5 }, 3) : [];
    p.need(16 + Math.min(items.length, 4) * 12 + noteLines.length * 11);
    const voided = isVoid(o.status);
    const total = o.total ?? 0;
    const due = voided ? 0 : Math.max(0, o.due ?? 0);
    p.text(dayText(o.created_at), COL.date, { size: 9.5 });
    p.text(`#${o.order_number}${o.source === 'kaarbar' ? ' (Kaarbar)' : ''}${voided ? ` · ${o.status}` : ''}`, COL.number, { size: 9.5, weight: 'semibold' });
    p.text(moneyText(total), COL.total, money);
    p.text(voided ? '—' : moneyText(total - due), COL.paid, money);
    p.text(voided ? '—' : moneyText(due), COL.due, money);
    p.text(moneyText(balances.get(o.id) ?? 0), COL.bal, { ...money, weight: 'semibold' });
    p.y += 13;
    for (const item of items) {
      p.need(12);
      const name = [item.product_name, item.variant_label].filter(Boolean).join(' · ');
      const opts: TextOptions = { size: 8.5, color: GREY };
      p.text(w.ellipsize(`${item.quantity} × ${name}`, COL.total - COL.number - 50, opts), COL.number + 8, opts);
      p.text(moneyText(item.line_total), COL.total, { ...opts, align: 'right' });
      p.y += 11.5;
    }
    for (const line of noteLines) {
      p.need(11);
      p.text(line, COL.number + 8, { size: 8.5, color: GREY });
      p.y += 11;
    }
    p.y += 3;
    p.rule(0.4);
    p.y += 15;
  }

  if (oldestFirst.length === 0 && input.previousLeft <= 0) {
    p.text('No orders yet.', M, { size: 10, color: GREY });
  }

  // Page numbers
  const pages = doc.getPages();
  pages.forEach((page, i) => {
    w.draw(page, `Page ${i + 1} of ${pages.length}`, R, H - 24, { size: 8, color: GREY, align: 'right' });
  });
  return doc.save();
}

/** Builds the PDF and starts the download ("Statement - Name - 4 Dec 2026.pdf"). */
export async function downloadStatementPdf(input: StatementInput): Promise<void> {
  const bytes = await buildStatementPdf(input);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = statementFileName(input.customerName, input.now);
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
