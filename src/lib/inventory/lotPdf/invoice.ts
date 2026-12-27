import { textLines, tkAmount, type PdfText } from '../../kaarbar/oldSales';

/**
 * Fix 153: reading a supplier's invoice PDF for a new lot. Each seller's
 * layout is a template (detect + parse); readInvoice runs the first that
 * recognises the file and then the same safety checks for every seller.
 * The file is read in the browser and never uploaded.
 */

export interface InvoiceLine {
  name: string;
  qty: number;
  unitPrice: number;
  total: number;
}

export interface Invoice {
  templateId: string;
  supplierName: string;
  supplierCountry: string;
  currency: 'BDT';
  invoiceNo: string;
  /** YYYY-MM-DD (the date printed on the invoice, Dhaka time). */
  date: string | null;
  lines: InvoiceLine[];
  discountPercent: number;
  shipping: number;
  grandTotal: number | null;
}

export interface InvoiceTemplate {
  id: string;
  detect: (pieces: readonly PdfText[]) => boolean;
  parse: (pieces: readonly PdfText[]) => Invoice;
}

type Line = ReturnType<typeof textLines>[number];

/** The text right after a label on the same line: the rest of the label's
 *  own piece, else the next piece ("Grand Total:" "3400"). */
function valueNext(line: Line, label: RegExp): string | null {
  const at = line.parts.findIndex((p) => label.test(p.str.trim()));
  if (at < 0) return null;
  const own = line.parts[at].str.trim().replace(label, '').trim();
  if (own !== '') return own;
  return line.parts[at + 1]?.str.trim() ?? null;
}

function findValue(lines: readonly Line[], label: RegExp): string | null {
  for (const l of lines) {
    const v = valueNext(l, label);
    if (v !== null) return v;
  }
  return null;
}

function numberOf(text: string | null): number | null {
  return text === null ? null : tkAmount(text);
}

type Col = 'name' | 'qty' | 'price' | 'total';

/* ---------------------------------------- YesStyle Bangladesh (quotation) */

const yesstyle: InvoiceTemplate = {
  id: 'yesstyle-bd-quotation',
  detect: (pieces) => {
    const all = pieces.map((p) => p.str).join(' ');
    return /quotation invoice/i.test(all) && /yesstyle\s+bangladesh/i.test(all);
  },
  parse: (pieces) => {
    const lines = textLines(pieces);
    const invoiceNo = findValue(lines, /^invoice\s*#\s*:?/i) ?? '';
    const dateText = findValue(lines, /^date\s*:/i) ?? '';
    const date = /^(\d{4}-\d{2}-\d{2})/.exec(dateText)?.[1] ?? null;
    const company = findValue(lines, /^company name\s*:?/i) ?? 'YesStyle Bangladesh';

    const headerAt = lines.findIndex((l) => /product name/i.test(l.text) && /\bqty\b/i.test(l.text) && /unit price/i.test(l.text));
    const out: InvoiceLine[] = [];
    if (headerAt >= 0) {
      const head = lines[headerAt];
      const x = (re: RegExp) => head.parts.find((p) => re.test(p.str.trim()))?.x ?? 0;
      const cols: { key: Col; x: number }[] = [
        { key: 'name', x: x(/^product name$/i) },
        { key: 'qty', x: x(/^qty$/i) },
        { key: 'price', x: x(/^unit price$/i) },
        { key: 'total', x: x(/^total$/i) },
      ];
      cols.sort((a, b) => a.x - b.x);
      const colOf = (px: number): Col => {
        let at: Col = cols[0].key;
        for (const c of cols) if (px >= c.x - 4) at = c.key;
        return at;
      };
      let current: { name: string[]; qty: string; price: string; total: string } | null = null;
      const rows: { name: string[]; qty: string; price: string; total: string }[] = [];
      for (const l of lines.slice(headerAt + 1)) {
        if (/^summary\b/i.test(l.text)) break;
        const cell: Record<Col, string[]> = { name: [], qty: [], price: [], total: [] };
        for (const p of l.parts) cell[colOf(p.x)].push(p.str.trim());
        const hasNumbers = cell.qty.length + cell.price.length + cell.total.length > 0;
        if (hasNumbers) {
          current = { name: cell.name, qty: cell.qty.join(' '), price: cell.price.join(' '), total: cell.total.join(' ') };
          rows.push(current);
        } else if (current) {
          current.name.push(...cell.name);
        }
      }
      for (const r of rows) {
        out.push({
          name: r.name.join(' ').replace(/\s+/g, ' ').trim(),
          qty: Number(r.qty.replace(/,/g, '')),
          unitPrice: numberOf(r.price) ?? Number.NaN,
          total: numberOf(r.total) ?? Number.NaN,
        });
      }
    }
    return {
      templateId: 'yesstyle-bd-quotation',
      supplierName: company,
      supplierCountry: 'Bangladesh',
      currency: 'BDT',
      invoiceNo,
      date,
      lines: out,
      discountPercent: numberOf(findValue(lines, /^discount\s*:/i)) ?? 0,
      shipping: numberOf(findValue(lines, /^shipping cost\s*:/i)) ?? 0,
      grandTotal: numberOf(findValue(lines, /^grand total\s*:/i)),
    };
  },
};

/** Every known invoice layout. A new seller = one more template here. */
export const INVOICE_TEMPLATES: readonly InvoiceTemplate[] = [yesstyle];

export const UNKNOWN_LAYOUT = 'This invoice layout is not known yet. Ask your developer to add it.';

const paisa = (n: number) => Math.round(n * 100);

function taka(n: number): string {
  return `৳${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/** The invoice, or why it can't be used (then nothing is added). */
export function readInvoice(pieces: readonly PdfText[], today: string): { invoice: Invoice | null; error: string | null } {
  const template = INVOICE_TEMPLATES.find((t) => t.detect(pieces));
  if (!template) return { invoice: null, error: UNKNOWN_LAYOUT };
  const inv = template.parse(pieces);
  const refuse = (error: string) => ({ invoice: null, error: `${error} Nothing was added.` });
  if (inv.lines.length === 0) return refuse('No products were found on the invoice.');
  for (const [i, l] of inv.lines.entries()) {
    const which = `Line ${i + 1} (${l.name || 'no name'})`;
    if (!Number.isInteger(l.qty) || l.qty <= 0) return refuse(`${which}: the quantity is not a whole number above 0.`);
    if (!Number.isFinite(l.unitPrice) || !Number.isFinite(l.total) || l.unitPrice < 0) return refuse(`${which}: the price could not be read.`);
    if (paisa(l.qty * l.unitPrice) !== paisa(l.total)) return refuse(`${which}: ${l.qty} x ${taka(l.unitPrice)} is not ${taka(l.total)}.`);
  }
  if (inv.grandTotal === null) return refuse('The Grand Total could not be read.');
  const sum = inv.lines.reduce((s, l) => s + paisa(l.total), 0);
  const discount = Math.round((sum * inv.discountPercent) / 100);
  const expected = sum - discount + paisa(inv.shipping);
  if (expected !== paisa(inv.grandTotal)) {
    return refuse(`The products add up to ${taka(expected / 100)} after discount and shipping, but the invoice's Grand Total is ${taka(inv.grandTotal)}.`);
  }
  if (!inv.date) return refuse('The invoice date could not be read.');
  if (inv.date > today) return refuse(`The invoice date (${inv.date}) is in the future.`);
  return { invoice: inv, error: null };
}
