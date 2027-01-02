import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { SAMPLE_EXPENSES, expenseReportPieces, invoicePieces, type Piece } from '../src/test/fix153Layout';

// Fix 153: the Kaarbar expense PDF in Import from Kaarbar → Expenses, and a
// supplier invoice PDF in Inventory → New lot ("Match the products"), at
// 390px in light and dark. NOTHING IS SAVED: the PDFs are made up here
// (fake shop, fake client, fake phone); the Kaarbar status, money lists,
// the shop's product list and lot_pdf_aliases are answered in the browser;
// kaarbar_import_expenses and inventory_save_lot are blocked (a call fails
// the test).

const SHOTS = 'reports/fix-153-frames';

let admin: TestSession;
const realWrites: string[] = [];

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
});

/** The made-up pieces as a real one-or-more-page PDF. */
async function makePdf(pieces: readonly Piece[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = Math.max(...pieces.map((p) => p.page));
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage([595, 842]);
    for (const p of pieces.filter((x) => x.page === n)) page.drawText(p.str, { x: p.x, y: p.y, size: p.size, font });
  }
  return Buffer.from(await doc.save());
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

const block = (name: string) => (route: Route) => {
  realWrites.push(name);
  return json(route, { message: 'blocked by the test' }, 500);
};

async function open(page: Page, path: string, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await useSessionInPage(page, admin);
  await page.goto(path);
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll at 390px').toBeLessThanOrEqual(0);
}

/* ------------------------------------------------- Kaarbar expense PDF */

const ACCOUNTS = [
  { id: '00000000-0000-4000-8153-0000000000a1', name: 'Cash', kind: 'cash', payment_method: 'cash', sort_order: 1, archived: false },
  { id: '00000000-0000-4000-8153-0000000000a2', name: 'bKash', kind: 'bkash', payment_method: 'bkash', sort_order: 2, archived: false },
  { id: '00000000-0000-4000-8153-0000000000a3', name: 'With Steadfast', kind: 'steadfast', payment_method: 'cod_steadfast', sort_order: 9, archived: false },
];
const CATEGORIES = ['Salaries', 'Materials', 'Bank Fees', 'Subscriptions (Ai / Services)', 'Customers Gifts / Disbursement / Offer'].map((name, i) => ({
  id: `00000000-0000-4000-8153-0000000000c${i}`,
  name,
  sort_order: i,
  archived: false,
}));

async function answerKaarbar(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/kaarbar_/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    if (name === 'kaarbar_status') {
      return json(route, { start_date: '2026-11-13', today: '2026-12-27', locked_months: [], bill_nos: ['110'], last_customers: null, last_expenses: null });
    }
    // The other cards' status reads go through; anything that writes is blocked.
    return /status$|_check$/.test(name) ? route.fallback() : block(name)(route);
  });
  await page.route(/\/rest\/v1\/money_accounts\?/, (route) => json(route, ACCOUNTS));
  await page.route(/\/rest\/v1\/money_categories\?/, (route) => json(route, CATEGORIES));
  await page.route(/\/rest\/v1\/parties_payable\?/, (route) => json(route, []));
}

for (const theme of ['light', 'dark'] as const) {
  test(`Expenses card reads the Kaarbar PDF: Paid from, categories matched, already on the site, future dates kept out (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await answerKaarbar(page);
    // Fix 154: the card is on Money → Expenses → Upload PDF now.
    await open(page, '/admin?tab=money&m=upload-expenses', theme);
    await expect(page.locator('.adm-page-header__title')).toHaveText('Upload expenses', { timeout: 30_000 });
    const card = page.getByTestId('kb-expenses');
    await expect(card).toContainText('Excel (.xlsx) or PDF');

    await page.getByTestId('kb-expenses-file').setInputFiles({
      name: 'expense_2026-12-01_to_2027-01-31.pdf',
      mimeType: 'application/pdf',
      buffer: await makePdf(expenseReportPieces()),
    });
    const preview = page.getByTestId('kb-expenses-preview');
    await expect(preview).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('kb-pdf-read')).toContainText('All 11 expenses');
    await expect(page.getByTestId('kb-pdf-read')).toContainText('৳22,560');
    await expect(page.getByTestId('kb-paid-from')).toHaveValue(ACCOUNTS[0].id);
    await expect(page.getByTestId('kb-paid-from').locator('option')).toHaveText(['Cash', 'bKash']);

    // 11 rows: 8 new, 1 already on the site (Bill 110), the two 1 January rows
    // stay out: this status has no advance_days, as before migration-094 (Fix
    // 154 imports them once it is run; e2e/fix-154-screens.spec.ts).
    await expect(page.getByTestId('kb-count-new')).toContainText('8');
    await expect(page.getByTestId('kb-count-already')).toContainText('1');
    await expect(page.getByTestId('kb-count-bad')).toContainText('2');
    await expect(page.locator('[data-testid="kb-expense-row"][data-status="bad"]').first()).toContainText('Needs the latest database update');
    // "Salaries Expense" → the site's "Salaries": no new category.
    await expect(page.getByTestId('kb-categories')).toContainText('Salaries');
    await expect(page.getByTestId('kb-categories')).not.toContainText('Salaries Expense');
    await expect(page.getByTestId('kb-categories').getByText('new category')).toHaveCount(0);
    await expect(page.locator('[data-testid="kb-expense-row"][data-status="new"]').first()).toContainText('Cash');

    await page.getByTestId('kb-paid-from').selectOption(ACCOUNTS[1].id);
    await expect(page.locator('[data-testid="kb-expense-row"][data-status="new"]').first()).toContainText('bKash');
    await expect(page.getByTestId('kb-decreases')).toContainText('bKash goes down (8)');
    await expect(page.getByTestId('kb-expenses-import')).toHaveText('Import 8…');
    await noSideScroll(page);
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/expense-pdf-preview-390-${theme}.png` });
  });
}

test('Expenses card: a PDF whose rows do not add up is refused and nothing is shown to import (390px, light)', async ({ page }) => {
  test.setTimeout(120_000);
  await answerKaarbar(page);
  await open(page, '/admin?tab=money&m=upload-expenses', 'light');
  await expect(page.locator('.adm-page-header__title')).toHaveText('Upload expenses', { timeout: 30_000 });
  await page.getByTestId('kb-expenses-file').setInputFiles({
    name: 'expense.pdf',
    mimeType: 'application/pdf',
    buffer: await makePdf(expenseReportPieces(SAMPLE_EXPENSES.slice(1), { count: 11 })),
  });
  await expect(page.getByTestId('kb-expenses-error')).toHaveText('The PDF could not be read completely: found 10 expenses, the report says 11. Nothing was imported.', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('kb-expenses-preview')).toHaveCount(0);
  await expect(page.getByTestId('kb-expenses-import')).toBeDisabled();
  await page.screenshot({ path: `${SHOTS}/expense-pdf-refused-390-light.png` });
});

/* ----------------------------------------------- supplier invoice PDF */

const unit = (n: number, product: string, option: string | null) => ({
  product_id: `00000000-0000-4000-8153-00000000010${n}`,
  variant_id: option ? `00000000-0000-4000-8153-00000000020${n}` : null,
  sku: `F153-${n}`,
  product_name: product,
  option_label: option,
  is_active: true,
  weight_grams: null,
  weight_source: null,
  site_stock: 4,
  in_stock: true,
  selling_price: 1500,
  lot_pieces_left: 0,
  lot_rows: 0,
  stock_unit: 'pcs',
  pack_size: 1,
  latest_unit_cost: 0,
});

const UNITS = [
  unit(1, 'CeraVe Hydrating Cleanser', '87 ml'),
  unit(2, 'CeraVe Hydrating Cleanser', '236 ml'),
  unit(3, 'CeraVe Hydrating Cleanser', '473 ml'),
  unit(4, 'Celimax The Vita-A Retinal Shot Tightening Booster 15ml', null),
  unit(5, 'Dr. Althea 345 Relief Cream', '15 ml'),
  unit(6, 'Dr. Althea 345 Relief Cream', '50 ml'),
  unit(7, 'Anua Azelaic Acid 10 Hyaluron Redness Soothing Serum 30ml', null),
  unit(8, 'Anua Heartleaf 77% Soothing Toner 250ml', null),
];

async function answerLot(page: Page, aliases: 'empty' | 'remembered' | 'missing', saved: unknown[][]): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/inventory_stock_units/, (route) => json(route, UNITS));
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot/, block('inventory_save_lot'));
  await page.route(/\/rest\/v1\/rpc\/money_set_lot_payments/, block('money_set_lot_payments'));
  await page.route(/\/rest\/v1\/lot_pdf_aliases/, (route) => {
    const method = route.request().method();
    if (method === 'POST') {
      saved.push((route.request().postDataJSON() ?? []) as unknown[]);
      return json(route, [], 201);
    }
    if (aliases === 'missing') return json(route, { code: 'PGRST205', message: "Could not find the table 'public.lot_pdf_aliases'" }, 404);
    if (aliases === 'remembered') {
      return json(route, [{ alias_key: 'dr althea 345 relief cream 15 ml', product_id: UNITS[5].product_id, variant_id: UNITS[5].variant_id }]);
    }
    return json(route, []);
  });
}

async function openLot(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await open(page, '/admin?tab=inventory&inv=new', theme);
  await expect(page.getByLabel('Search product to add')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('inv-pdf')).toBeEnabled({ timeout: 30_000 });
}

async function pickInvoice(page: Page): Promise<void> {
  await page.getByTestId('inv-pdf-input').setInputFiles({ name: 'invoice.pdf', mimeType: 'application/pdf', buffer: await makePdf(invoicePieces()) });
  await expect(page.getByTestId('lpm-sheet')).toBeVisible({ timeout: 30_000 });
}

for (const theme of ['light', 'dark'] as const) {
  test(`New lot → Import from PDF: Match the products, nothing pre-picked, neutral button, rows land in the lot (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(150_000);
    const saved: unknown[][] = [];
    await answerLot(page, 'empty', saved);
    await openLot(page, theme);
    await expect(page.getByTestId('inv-item')).toHaveCount(0);
    await pickInvoice(page);

    const lines = page.getByTestId('lpm-line');
    await expect(lines).toHaveCount(4);
    await expect(lines.nth(0)).toContainText('Cerave hydrating facial cleanser for normal to dry skin 87ml');
    await expect(lines.nth(0)).toContainText('1 x ৳900');
    // Nothing is picked from a guess; the right size comes first.
    await expect(page.locator('[data-testid="lpm-chip"][aria-checked="true"]')).toHaveCount(0);
    await expect(lines.nth(0).getByTestId('lpm-chip').first()).toHaveText('CeraVe Hydrating Cleanser · 87 ml');
    const add = page.getByTestId('lpm-add');
    await expect(add).toBeDisabled();
    await noSideScroll(page);
    const bg = await add.evaluate((el) => getComputedStyle(el).backgroundColor.replace(/\s/g, ''));
    expect(bg, 'the sheet button is neutral, not orange').not.toBe('rgb(255,122,69)');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/match-sheet-open-390-${theme}.png` });

    // Pick the first suggestion on lines 1-3; leave line 4 open.
    for (const i of [0, 1, 2]) await lines.nth(i).getByTestId('lpm-chip').first().click();
    await expect(page.locator('[data-testid="lpm-chip"][aria-checked="true"]')).toHaveCount(3);
    await expect(lines.nth(0).locator('[aria-checked="true"]')).toHaveText('CeraVe Hydrating Cleanser · 87 ml');
    await expect(add).toHaveText('Add 3 products to the lot');
    await expect(add).toBeEnabled();
    await lines.nth(2).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/match-sheet-picked-390-${theme}.png` });

    await add.click();
    await expect(page.getByTestId('lpm-sheet')).toBeHidden();
    await expect(page.getByTestId('inv-item')).toHaveCount(3);
    await expect(page.getByTestId('inv-import-problems')).toContainText('Not matched');
    await expect(page.getByTestId('inv-import-problems')).toContainText('Anua Azelaic Acid');
    // Fix 166 Part A: the supplier box (placeholder now 'Pick or type').
    await expect(page.getByTestId('inv-supplier')).toHaveValue('YesStyle Bangladesh');
    await expect(page.getByLabel('Lot date').first()).toHaveValue('2026-12-21');
    await expect(page.getByLabel('Notes')).toHaveValue('Invoice quo-467-261221 (YesStyle Bangladesh)');
    await expect(page.getByTestId('inv-pdf-note')).toHaveCount(0);
    // The three matches are remembered (the write is answered here).
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toHaveLength(3);
    expect(saved[0][0]).toMatchObject({ supplier_key: 'yesstyle bangladesh', alias_key: 'cerave hydrating facial cleanser normal dry skin 87 ml', product_id: UNITS[0].product_id });
    await noSideScroll(page);
    await page.getByTestId('inv-products').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/lot-after-pdf-390-${theme}.png` });
  });
}

test('New lot → Import from PDF: a remembered line starts picked; Cancel changes nothing (390px, light)', async ({ page }) => {
  test.setTimeout(120_000);
  const saved: unknown[][] = [];
  await answerLot(page, 'remembered', saved);
  await openLot(page, 'light');
  await pickInvoice(page);
  const checked = page.locator('[data-testid="lpm-chip"][aria-checked="true"]');
  await expect(checked).toHaveCount(1);
  await expect(checked).toContainText('Dr. Althea 345 Relief Cream · 50 ml');
  await expect(checked).toContainText('Remembered');
  await expect(page.getByTestId('lpm-add')).toHaveText('Add 1 product to the lot');
  await page.getByTestId('lpm-line').nth(2).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/match-sheet-remembered-390-light.png` });
  await page.getByTestId('lpm-cancel').click();
  await expect(page.getByTestId('lpm-sheet')).toBeHidden();
  await expect(page.getByTestId('inv-item')).toHaveCount(0);
  await expect(page.getByTestId('inv-supplier')).toHaveValue('');
  expect(saved).toEqual([]);
});

test('New lot → Import from PDF before migration-093: still works, says matches are not remembered; search finds any product (390px, dark)', async ({ page }) => {
  test.setTimeout(120_000);
  const saved: unknown[][] = [];
  await answerLot(page, 'missing', saved);
  await openLot(page, 'dark');
  await pickInvoice(page);
  await expect(page.getByTestId('lpm-remember-note')).toContainText('needs the latest database update');
  const last = page.getByTestId('lpm-line').nth(3);
  await last.getByTestId('lpm-search').fill('heartleaf');
  await last.getByTestId('lpm-result').first().click();
  await expect(last.locator('[aria-checked="true"]')).toHaveText('Anua Heartleaf 77% Soothing Toner 250ml');
  await page.getByTestId('lpm-line').nth(0).getByTestId('lpm-skip').check();
  await expect(page.getByTestId('lpm-add')).toHaveText('Add 1 product to the lot');
  await page.screenshot({ path: `${SHOTS}/match-sheet-search-390-dark.png` });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('lpm-sheet')).toBeHidden();
  await expect(page.getByTestId('inv-item')).toHaveCount(0);
});
