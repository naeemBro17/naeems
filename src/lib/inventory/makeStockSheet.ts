import { loadInvoiceFonts, type InvoiceFile } from '../invoice/invoiceOutput';
import type { StockSheetGroup } from './stockSheetPdf';
import { stockSheetStamp } from './stockSheet';

export async function makeStockSheetFile(groups: readonly StockSheetGroup[], now: Date = new Date()): Promise<InvoiceFile> {
  const [{ buildStockSheetPdf }, fonts] = await Promise.all([import('./stockSheetPdf'), loadInvoiceFonts()]);
  const made = await buildStockSheetPdf(
    { groups: [...groups], stamp: stockSheetStamp(now) },
    { regular: fonts.latin.regular, semibold: fonts.latin.semibold, bold: fonts.latin.bold }
  );
  const fileName = `Stock sheet ${now.toLocaleDateString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' })}.pdf`;
  const blob = new Blob([made.bytes as BlobPart], { type: 'application/pdf' });
  return { blob, file: new File([blob], fileName, { type: 'application/pdf' }), fileName, pageCount: made.pageCount };
}
