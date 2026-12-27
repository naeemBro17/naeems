import { textLines, tkAmount, type PdfText } from './oldSales';
import { parseDateCell, type ExpenseRow } from './parse';

/**
 * Fix 153: Kaarbar's "All Transactions Report" with Type: Expense, as a
 * PDF, turned into the same rows the Excel Expense Report gives
 * (readExpenses). Pure: the card and the unit tests use the same code.
 *
 * Columns: Date | Txn. Type | Name | Total Amount | Rec/Paid Amt | Balance.
 * Each column starts at its header word's x. A row starts with a date
 * ("01 Jan 2027"); a long Name wraps onto the next lines with nothing in
 * the other columns, so those lines belong to the row above.
 *
 * Safety: the rows must add up to the report's "Total Amount" and their
 * number must equal "Total Transactions"; otherwise nothing is returned.
 */

export interface ExpensePdfResult {
  rows: ExpenseRow[];
  error: string | null;
  reportTotal: number | null;
  reportCount: number | null;
}

type Col = 'date' | 'type' | 'name' | 'total' | 'paid' | 'balance';

const HEADER: readonly [Col, RegExp][] = [
  ['date', /^date$/i],
  ['type', /^txn\.?(\s+type)?$/i],
  ['name', /^name$/i],
  ['total', /^total(\s+amount)?$/i],
  ['paid', /^rec\s*\/\s*paid(\s+amt)?$/i],
  ['balance', /^balance$/i],
];

const ROW_DATE = /^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/;

type Line = ReturnType<typeof textLines>[number];

interface ColumnStart {
  key: Col;
  x: number;
}

/** The table header line: every column word on one line. */
function headerColumns(line: Line): ColumnStart[] | null {
  const found: ColumnStart[] = [];
  for (const [key, re] of HEADER) {
    const part = line.parts.find((p) => re.test(p.str.trim()));
    if (!part) return null;
    found.push({ key, x: part.x });
  }
  return found.sort((a, b) => a.x - b.x);
}

/** The column a piece starts in (pieces are left-aligned under the header). */
function columnOf(x: number, cols: readonly ColumnStart[]): Col {
  let at: Col = cols[0].key;
  for (const c of cols) if (x >= c.x - 2) at = c.key;
  return at;
}

function lineCells(line: Line, cols: readonly ColumnStart[]): Partial<Record<Col, string>> {
  const out: Partial<Record<Col, string>> = {};
  for (const p of line.parts) {
    const k = columnOf(p.x, cols);
    const text = p.str.trim();
    if (text === '') continue;
    out[k] = out[k] ? `${out[k]} ${text}` : text;
  }
  return out;
}

/** The text on the same line to the right of a label ("Type:" → "Expense"). */
function valueAfter(line: Line, label: RegExp): string | null {
  const at = line.parts.findIndex((p) => label.test(p.str.trim()));
  if (at < 0) return null;
  const own = line.parts[at].str.trim().replace(label, '').trim();
  const rest = line.parts
    .slice(at + 1)
    .map((p) => p.str.trim())
    .join(' ');
  return `${own} ${rest}`.replace(/\s+/g, ' ').trim();
}

interface Draft {
  cells: Record<Col, string[]>;
}

function emptyDraft(): Draft {
  return { cells: { date: [], type: [], name: [], total: [], paid: [], balance: [] } };
}

function joined(parts: readonly string[]): string {
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function tkText(n: number): string {
  return `Tk. ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

const fail = (error: string, reportTotal: number | null = null, reportCount: number | null = null): ExpensePdfResult => ({
  rows: [],
  error,
  reportTotal,
  reportCount,
});

export const NOT_EXPENSE_REPORT = 'This is not an Expense report. In Kaarbar choose Type: Expense and download it again.';

export function readExpensePdf(pieces: readonly PdfText[]): ExpensePdfResult {
  const lines = textLines(pieces);
  const headers = new Map<number, ColumnStart[]>();
  lines.forEach((l, i) => {
    const cols = headerColumns(l);
    if (cols) headers.set(i, cols);
  });
  if (headers.size === 0) {
    return fail('This does not look like Kaarbar’s All Transactions Report: the columns Date, Txn. Type, Name and Total Amount were not found.');
  }

  // The report's own figures, from the lines above the first table header.
  const firstHeader = Math.min(...headers.keys());
  let typeText: string | null = null;
  let reportTotal: number | null = null;
  let reportCount: number | null = null;
  for (const line of lines.slice(0, firstHeader)) {
    typeText ??= valueAfter(line, /^type\s*:/i);
    if (reportTotal === null) {
      const total = valueAfter(line, /^total amount\s*:?/i);
      if (total) reportTotal = tkAmount(total);
    }
    const count = /total transactions\s*:?\s*(\d+)/i.exec(line.text);
    if (count && reportCount === null) reportCount = Number(count[1]);
  }
  if (!typeText || !/^expenses?\b/i.test(typeText)) return fail(NOT_EXPENSE_REPORT, reportTotal, reportCount);

  // Pages with their own table header: lines above it there are the page's
  // title block, not rows.
  const headerAt = new Map<number, number>();
  for (const i of headers.keys()) if (!headerAt.has(lines[i].page)) headerAt.set(lines[i].page, i);

  const drafts: Draft[] = [];
  let cols: ColumnStart[] = headers.get(firstHeader) ?? [];
  let current: Draft | null = null;
  for (let i = firstHeader; i < lines.length; i++) {
    const line = lines[i];
    const pageHeader = headerAt.get(line.page);
    if (pageHeader !== undefined && i < pageHeader) continue;
    const isHeader = headers.get(i);
    if (isHeader) {
      cols = isHeader;
      current = null;
      continue;
    }
    if (/report generated on/i.test(line.text) || /^(grand\s+)?total\b/i.test(line.text) || /^page\s+\d+/i.test(line.text)) {
      current = null;
      continue;
    }
    const cells = lineCells(line, cols);
    if (cells.date && ROW_DATE.test(cells.date)) {
      current = emptyDraft();
      drafts.push(current);
    } else if (!current) {
      continue;
    }
    for (const [k, v] of Object.entries(cells) as [Col, string][]) current.cells[k].push(v);
  }

  const rows: ExpenseRow[] = drafts.map((d, index) => {
    const dateText = joined(d.cells.date);
    const txn = joined(d.cells.type);
    const bill = /^(.*?)\s*#\s*(\S+)$/.exec(txn);
    return {
      n: index + 1,
      date: parseDateCell(dateText),
      dateText,
      billNo: bill ? bill[2] : '',
      type: bill ? bill[1].trim() : txn,
      category: joined(d.cells.name),
      mode: '',
      amount: tkAmount(joined(d.cells.total)),
      note: '',
    };
  });

  if (rows.length === 0) return fail('The PDF has no expenses under the header.', reportTotal, reportCount);
  if (reportCount === null || reportTotal === null) {
    return fail('The PDF could not be read completely: the report’s Total Amount or Total Transactions was not found. Nothing was imported.', reportTotal, reportCount);
  }
  if (rows.length !== reportCount) {
    return fail(
      `The PDF could not be read completely: found ${rows.length} expense${rows.length === 1 ? '' : 's'}, the report says ${reportCount}. Nothing was imported.`,
      reportTotal,
      reportCount
    );
  }
  const sumPaisa = rows.reduce((s, r) => s + Math.round((r.amount ?? 0) * 100), 0);
  if (rows.some((r) => r.amount === null) || sumPaisa !== Math.round(reportTotal * 100)) {
    return fail(
      `The PDF could not be read completely: the expenses found add up to ${tkText(sumPaisa / 100)}, the report says ${tkText(reportTotal)}. Nothing was imported.`,
      reportTotal,
      reportCount
    );
  }
  return { rows, error: null, reportTotal, reportCount };
}

/** "Salaries Expense" → "Salaries" (Kaarbar's PDF adds the word to every name). */
export function withoutExpenseWord(name: string): string {
  return name.replace(/\s+expense\s*$/i, '').trim();
}

/**
 * The site category a PDF row's Name stands for: the same name, else the
 * name without the trailing "Expense", else the Name as it is (the import
 * then makes it a new category, as for Excel).
 */
export function siteCategoryName(name: string, siteNames: readonly string[]): string {
  const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const full = siteNames.find((s) => key(s) === key(name));
  if (full) return full;
  const short = withoutExpenseWord(name);
  if (short !== '' && short !== name.trim()) {
    const found = siteNames.find((s) => key(s) === key(short));
    if (found) return found;
  }
  return name;
}
