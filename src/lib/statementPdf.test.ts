import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fontFilesFromDisk, pdfPageCount, pdfPageText, renderPdfPage } from '../../e2e/helpers/invoicePdf';
import { invoiceShop } from './invoice/invoiceShop';
import type { CustomerPageOrder, StatementLine } from './customerProfileApi';

vi.mock('./invoice/invoiceOutput', () => ({ loadInvoiceFonts: async () => fontFilesFromDisk() }));

const { buildStatementPdf, statementFileName, statementTotals } = await import('./statementPdf');

const order = (id: string, at: string, total: number, due: number, extra: Partial<CustomerPageOrder> = {}): CustomerPageOrder => ({
  id,
  order_number: `NM-${id}`,
  created_at: at,
  status: 'delivered',
  item_count: 1,
  total,
  due,
  note: null,
  source: 'web',
  ...extra,
});

const orders: CustomerPageOrder[] = [
  order('3', '2026-12-02T10:00:00Z', 999, 999, { status: 'shipped' }),
  order('2', '2026-11-29T10:00:00Z', 3950, 0, { note: 'Paid by bKash, sister sent it' }),
  order('1', '2026-07-27T10:00:00Z', 2400, 0, { source: 'kaarbar', order_number: 'SS1046' }),
  order('0', '2026-07-01T10:00:00Z', 500, 500, { status: 'cancelled' }),
];
const lines: StatementLine[] = [
  { order_id: '3', product_name: 'CeraVe Foaming Cleanser', variant_label: '236ml', quantity: 1, line_total: 999 },
  { order_id: '2', product_name: 'La Roche-Posay Anthelios', variant_label: null, quantity: 2, line_total: 3950 },
];

describe('Fix 74.1 Statement PDF', () => {
  it('totals: bought and received leave cancelled orders out; to receive adds the previous balance', () => {
    expect(statementTotals(orders, 450)).toEqual({ bought: 7349, received: 6350, toReceive: 1449 });
  });

  it('one A4 page, oldest first, items and notes under each order, Bangla name drawn', async () => {
    const bytes = await buildStatementPdf({
      shop: invoiceShop({ shop_whatsapp_number: '8801560040012' }),
      customerName: 'মেগবা Farhana',
      phones: ['01956486686'],
      orders,
      lines,
      previousLeft: 450,
      now: new Date('2026-12-04T08:00:00Z'),
    });
    expect(await pdfPageCount(bytes)).toBe(1);
    mkdirSync('reports/fix-74-1-screens', { recursive: true });
    writeFileSync('reports/fix-74-1-screens/statement-sample.pdf', bytes);
    writeFileSync('reports/fix-74-1-screens/statement-sample.png', (await renderPdfPage(bytes, 1, 2)).png);
    const text = (await pdfPageText(bytes, 1)).join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('Statement of 4 Dec 2026');
    expect(text).toContain('01956-486686');
    expect(text).toContain('Previous balance');
    expect(text.indexOf('#SS1046')).toBeLessThan(text.indexOf('#NM-3'));
    expect(text).toContain('CeraVe Foaming Cleanser');
    expect(text).toContain('Paid by bKash, sister sent it');
  });

  it('file name', () => {
    expect(statementFileName('Farhana / Srabony', new Date('2026-12-04T08:00:00Z'))).toBe('Statement - Farhana Srabony - 4 Dec 2026.pdf');
  });
});
