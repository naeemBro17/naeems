import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { expenseReportPieces, type Piece } from '../src/test/fix153Layout';

// Fix 154: Money → Expenses gets "Add expense" and "Upload PDF"; the upload
// page holds the Kaarbar expense card; expenses may be dated up to 60 days
// ahead ("dated ahead"); the Balance check shows "Paid in advance". At 390px
// in light and dark. NOTHING IS SAVED: the expense list, the Kaarbar status
// and the money lists are answered in the browser, every write is blocked
// (a call fails the test). The Money page reads its live numbers and only
// gets a made-up "paid_in_advance" added in the browser.

const SHOTS = 'reports/fix-154-frames';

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

/** Today in Dhaka plus n days, as "YYYY-MM-DD" (the shop's own day). */
function dhakaDay(days: number): string {
  const now = new Date(Date.now() + 6 * 3600 * 1000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

const block = (name: string) => (route: Route) => {
  realWrites.push(name);
  return json(route, { message: 'blocked by the test' }, 500);
};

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

const ACCOUNTS = [
  { id: '00000000-0000-4000-8154-0000000000a1', name: 'Cash', kind: 'cash', payment_method: 'cash', sort_order: 1, archived: false },
  { id: '00000000-0000-4000-8154-0000000000a2', name: 'bKash', kind: 'bkash', payment_method: 'bkash', sort_order: 2, archived: false },
];
const CATEGORIES = ['Salaries', 'Materials', 'Bank Fees', 'Subscriptions (Ai / Services)', 'Customers Gifts / Disbursement / Offer'].map((name, i) => ({
  id: `00000000-0000-4000-8154-0000000000c${i}`,
  name,
  sort_order: i,
  archived: false,
}));

/** Every money write is blocked; the lists the screens read are made up. */
async function answerMoney(page: Page, rows: Record<string, unknown>[]): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/(money_add_entry|money_update_entry|money_delete_entry|kaarbar_import_expenses|kaarbar_undo_expenses)/, (route) =>
    block(new URL(route.request().url()).pathname.split('/').pop() ?? 'write')(route)
  );
  await page.route(/\/rest\/v1\/money_accounts\?/, (route) => json(route, ACCOUNTS));
  await page.route(/\/rest\/v1\/money_categories\?/, (route) => json(route, CATEGORIES));
  await page.route(/\/rest\/v1\/parties_payable\?/, (route) => json(route, []));
  await page.route(/\/rest\/v1\/money_movements\?/, (route) => {
    const url = decodeURIComponent(route.request().url());
    const from = /entry_date=gte\.(\d{4}-\d{2}-\d{2})/.exec(url)?.[1] ?? '';
    const to = /entry_date=lte\.(\d{4}-\d{2}-\d{2})/.exec(url)?.[1] ?? '';
    return json(route, rows.filter((r) => String(r.entry_date) >= from && String(r.entry_date) <= to));
  });
}

function movement(id: string, date: string, amount: number, category: number, note: string): Record<string, unknown> {
  return {
    id: `00000000-0000-4000-8154-00000000000${id}`,
    entry_date: date,
    account_id: ACCOUNTS[0].id,
    amount: -amount,
    type: 'expense',
    category_id: CATEGORIES[category].id,
    party_id: null,
    supplier_id: null,
    lot_id: null,
    order_id: null,
    payout_id: null,
    transfer_id: null,
    note,
    reference: null,
    bill_path: null,
    created_by_username: 'admin',
    created_at: `${date}T04:00:00Z`,
    updated_at: null,
    updated_by_username: null,
  };
}

for (const theme of ['light', 'dark'] as const) {
  test(`Expenses: Add expense and Upload PDF, months ahead, a row "dated ahead" (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    const ahead = dhakaDay(9);
    const aheadMonth = ahead.slice(0, 7);
    const thisMonth = dhakaDay(0).slice(0, 7);
    await answerMoney(page, [movement('1', ahead, 3000, 0, 'January salary, paid now'), movement('2', dhakaDay(0), 450, 1, 'Tape')]);
    await open(page, '/admin?tab=money&m=expenses', theme);
    await expect(page.locator('.adm-page-header__title')).toHaveText('Expenses', { timeout: 30_000 });

    const add = page.getByTestId('money-exp-add');
    const upload = page.getByTestId('money-exp-upload');
    await expect(add).toHaveText('Add expense');
    await expect(upload).toHaveText('Upload PDF');
    // Side by side at 390px, the same height, Add expense the one coloured button.
    const [a, u] = [await add.boundingBox(), await upload.boundingBox()];
    expect(a && u && Math.abs(a.y - u.y) < 1).toBe(true);
    const [addBg, pageBg] = await Promise.all([
      add.evaluate((el) => getComputedStyle(el).backgroundColor),
      page.evaluate(() => getComputedStyle(document.body).backgroundColor),
    ]);
    expect(addBg).not.toBe(pageBg);

    // Fix 155: the month arrows replace the old month list. This month is
    // shown; Next reaches the month ahead that holds an entry.
    const month = page.getByTestId('exp-month');
    const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    await expect(month).toHaveText(monthName(thisMonth));
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/expenses-buttons-390-${theme}.png` });

    if (aheadMonth !== thisMonth) {
      await page.getByRole('button', { name: 'Next month' }).click();
      await expect(month).toHaveText(monthName(aheadMonth));
    }
    const list = page.getByTestId('money-expenses');
    await expect(list.locator('.exp-row', { hasText: 'January salary' })).toContainText('dated ahead');
    if (aheadMonth === thisMonth) await expect(list.locator('.exp-row', { hasText: 'Tape' }).getByText('dated ahead')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/expenses-dated-ahead-390-${theme}.png` });

    await upload.click();
    await expect(page.locator('.adm-page-header__title')).toHaveText('Upload expenses', { timeout: 30_000 });
  });

  test(`Upload expenses: the Kaarbar PDF with two rows "dated ahead", Back to Expenses (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await answerMoney(page, []);
    await page.route(/\/rest\/v1\/rpc\/kaarbar_status/, (route) =>
      json(route, { start_date: '2026-11-13', today: '2026-12-27', advance_days: 60, locked_months: [], bill_nos: ['110'], last_customers: null, last_expenses: null })
    );
    await open(page, '/admin?tab=money&m=expenses', theme);
    await page.getByTestId('money-exp-upload').click();
    await expect(page.locator('.adm-page-header__title')).toHaveText('Upload expenses', { timeout: 30_000 });
    await expect(page.getByTestId('kb-expenses')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.kb-file')).toContainText('Choose PDF or Excel file');
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/upload-page-390-${theme}.png` });

    await page.getByTestId('kb-expenses-file').setInputFiles({
      name: 'expense_2026-12-01_to_2027-01-31.pdf',
      mimeType: 'application/pdf',
      buffer: await makePdf(expenseReportPieces()),
    });
    await expect(page.getByTestId('kb-expenses-preview')).toBeVisible({ timeout: 30_000 });
    // 11 rows: 10 new (the two 1 January rows dated ahead), 1 already on the site.
    await expect(page.getByTestId('kb-count-new').locator('b')).toContainText('10');
    await expect(page.getByTestId('kb-count-already').locator('b')).toHaveText('1');
    await expect(page.getByTestId('kb-dated-ahead')).toHaveCount(2);
    const first = page.getByTestId('kb-expense-row').first();
    await expect(first).toContainText('1 Jan 2027 dated ahead');
    await expect(page.getByTestId('kb-expenses-import')).toHaveText('Import 10…');
    await noSideScroll(page);
    await first.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/upload-pdf-dated-ahead-390-${theme}.png` });

    await page.locator('.adm-page-header').getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('.adm-page-header__title')).toHaveText('Expenses', { timeout: 30_000 });
  });

  test(`Money page: the Balance check shows "Paid in advance" only when above 0 (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    let advance = 2500;
    await page.route(/\/rest\/v1\/rpc\/money_summary/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { position?: Record<string, unknown> };
      if (body.position) body.position.paid_in_advance = advance;
      return route.fulfill({ response, json: body });
    });
    await open(page, '/admin?tab=money', theme);
    const check = page.getByTestId('money-check');
    await expect(check).toBeVisible({ timeout: 30_000 });
    await check.getByRole('button', { name: 'Show the sums' }).click();
    const line = check.getByTestId('money-check-advance');
    await expect(line).toContainText('Paid in advance');
    await expect(line).toContainText('−৳2,500');
    // Right under Paisa rounding, before "Should be".
    const labels = await check.getByTestId('money-check-sums').locator('.inv-line > span:first-child').allTextContents();
    expect(labels.indexOf('Paid in advance')).toBe(labels.indexOf('Paisa rounding') + 1);
    await line.scrollIntoViewIfNeeded();
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/balance-paid-in-advance-390-${theme}.png` });

    advance = 0;
    await page.reload();
    await expect(check).toBeVisible({ timeout: 30_000 });
    await check.getByRole('button', { name: 'Show the sums' }).click();
    await expect(check.getByTestId('money-check-sums')).toContainText('Paisa rounding');
    await expect(check.getByTestId('money-check-advance')).toHaveCount(0);
  });
}

test('Add expense: date up to 60 days ahead for an expense only; another kind goes back to today (390px, light)', async ({ page }) => {
  test.setTimeout(120_000);
  await answerMoney(page, []);
  await open(page, '/admin?tab=money&m=add&id=expense', 'light');
  const date = page.getByTestId('money-date');
  await expect(date).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('money-date-ahead-hint')).toHaveText('You can date an expense up to 60 days ahead.');
  await expect(date).toHaveAttribute('max', dhakaDay(60));
  await date.fill(dhakaDay(10));
  await expect(page.getByTestId('money-date-ahead')).toContainText('Paid in advance');
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/add-expense-dated-ahead-390-light.png` });

  // Too far ahead: refused before anything is sent.
  await date.fill(dhakaDay(61));
  await page.getByTestId('money-amount').fill('500');
  await page.getByTestId('money-add-form').locator('button[type="submit"]').click();
  await expect(page.getByTestId('money-add-form')).toContainText('That date is too far ahead.');

  // Another kind: the date goes back to today and the limit is today.
  await date.fill(dhakaDay(10));
  await page.getByTestId('money-kind-transfer').click();
  await expect(date).toHaveValue(dhakaDay(0));
  await expect(date).toHaveAttribute('max', dhakaDay(0));
  await expect(page.getByTestId('money-date-ahead-hint')).toHaveCount(0);
});
