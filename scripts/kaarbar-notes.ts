/*
 * Batch 74: reads every Kaarbar party statement PDF in a folder with the
 * site's own statement reader and writes each bill's note (the "Remarks:"
 * text) to a JSON file. Read only: the PDFs are never copied or changed.
 *
 *   npx tsx scripts/kaarbar-notes.ts "<folder with the PDFs>" <out.json>
 *
 * Keep the output outside the repo (it holds customer names).
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readStatement, type PdfText } from '../src/lib/kaarbar/oldSales';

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

function pdfFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pdfFiles(path);
    return /\.pdf$/i.test(name) ? [path] : [];
  });
}

interface NoteRow {
  file: string;
  party: string;
  phoneKey: string | null;
  billNo: string;
  date: string;
  total: number;
  note: string;
}

async function main(): Promise<void> {
  const [dir, outFile] = process.argv.slice(2);
  if (!dir || !outFile) {
    console.error('Usage: npx tsx scripts/kaarbar-notes.ts "<folder>" <out.json>');
    process.exit(1);
  }
  const rows: NoteRow[] = [];
  const errors: { file: string; error: string }[] = [];
  for (const file of pdfFiles(dir)) {
    const { statement, error } = readStatement(await pieces(file));
    if (!statement) {
      errors.push({ file, error: error ?? 'not read' });
      continue;
    }
    for (const b of statement.bills) {
      rows.push({
        file,
        party: statement.partyName,
        phoneKey: statement.phoneKey,
        billNo: b.billNo,
        date: b.date,
        total: b.total,
        note: b.note,
      });
    }
  }
  writeFileSync(outFile, JSON.stringify({ rows, errors }, null, 1));
  console.log(`${rows.length} bills, ${rows.filter((r) => r.note !== '').length} with a note, ${errors.length} files not read`);
}

void main();
