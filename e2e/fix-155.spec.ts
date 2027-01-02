import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 155: the new Money → Expenses page, one Expenses page behind every
// expense button, merged categories (migration-095), photos that upload as
// soon as they are picked.
//
// NOTHING IS SAVED. The Expenses screens get made-up entries answered in
// this browser; every money write is blocked (a call fails the test). The
// photo test answers Storage uploads here and the product save with an
// error. The database test is one transaction that is always rolled back.

const SHOTS = 'reports/fix-155-frames';

let admin: TestSession;
const realWrites: string[] = [];

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
});

/* ---------------------------------------------------------------- helpers */

/** Today in Dhaka plus n days, as "YYYY-MM-DD" (the shop's own day). */
function dhakaDay(days: number): string {
  const now = new Date(Date.now() + 6 * 3600 * 1000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
}
function shift(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m: string) => `${LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

const ACCOUNTS = [{ id: '00000000-0000-4000-8155-0000000000a1', name: 'Cash', kind: 'cash', payment_method: 'cash', sort_order: 1, archived: false }];
const NAMES = [
  'Materials',
  'Shipping Cost',
  'Subscriptions (Ai / Services)',
  'Salaries',
  'Customers Gifts / Disbursement / Offer and every other kind of present a customer may get',
  'Rent',
  'Bonus',
];
const CATEGORIES = NAMES.map((name, i) => ({ id: `00000000-0000-4000-8155-0000000000c${i}`, name, sort_order: i, archived: false }));
const cat = (name: string) => CATEGORIES.find((c) => c.name.startsWith(name))?.id ?? '';

let seq = 0;
function movement(date: string, amount: number, category: string, note: string): Record<string, unknown> {
  seq += 1;
  return {
    id: `00000000-0000-4000-8155-${String(seq).padStart(12, '0')}`,
    entry_date: date,
    account_id: ACCOUNTS[0].id,
    amount: -amount,
    type: 'expense',
    category_id: cat(category),
    party_id: null,
    supplier_id: null,
    lot_id: null,
    order_id: null,
    payout_id: null,
    transfer_id: null,
    note,
    reference: null,
    bill_path: seq % 4 === 0 ? 'bills/e2e.pdf' : null,
    created_by_username: 'admin',
    created_at: `${date}T04:00:00Z`,
    updated_at: null,
    updated_by_username: null,
  };
}

/** A believable year: every month so far, this month busier, one paid ahead. */
function sampleRows(): Record<string, unknown>[] {
  const today = dhakaDay(0);
  const thisMonth = today.slice(0, 7);
  const day = Math.min(Number(today.slice(8, 10)), 20);
  const d = (month: string, n: number) => `${month}-${String(Math.max(1, Math.min(n, 28))).padStart(2, '0')}`;
  const rows: Record<string, unknown>[] = [];
  for (let i = 1; i < Number(thisMonth.slice(5, 7)); i += 1) {
    const m = `${thisMonth.slice(0, 4)}-${String(i).padStart(2, '0')}`;
    rows.push(movement(d(m, 3), 2500 + i * 700, 'Materials', 'Tape and boxes'));
    rows.push(movement(d(m, 10), 15000, 'Salaries', 'Staff pay'));
  }
  const last = shift(thisMonth, -1);
  // Day 1, so "the same days of last month" has it even on the 1st (Fix 178).
  rows.push(movement(d(last, 1), 1200, 'Shipping Cost', 'Cargo'));
  rows.push(movement(d(thisMonth, 1), 1500, 'Materials', 'Bubble wrap'));
  rows.push(movement(d(thisMonth, Math.max(1, day - 4)), 900, 'Materials', 'Tape'));
  rows.push(movement(d(thisMonth, day), 600, 'Materials', 'Labels'));
  // Day 1 too: on the 1st only that day counts, and the two bills must both be in.
  rows.push(movement(d(thisMonth, 1), 2400, 'Subscriptions', 'Design app'));
  rows.push(movement(d(thisMonth, day), 3100, 'Subscriptions', 'Chat app'));
  rows.push(movement(d(thisMonth, day), 9000, 'Shipping Cost', 'Cargo from Sydney'));
  rows.push(movement(d(thisMonth, 5), 15000, 'Salaries', 'Staff pay'));
  rows.push(movement(d(thisMonth, 6), 1800, 'Customers Gifts', 'Eid gift boxes for regular customers, wrapped by hand'));
  rows.push(movement(dhakaDay(9), 9000, 'Rent', 'January rent, paid now'));
  return rows;
}

/** Answers the Expenses page's reads; blocks every money write. */
async function answerExpenses(page: Page, rows: Record<string, unknown>[], options: { fail?: boolean } = {}): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/(money_add_entry|money_update_entry|money_delete_entry|kaarbar_import_expenses|kaarbar_undo_expenses)/, (route) => {
    realWrites.push(new URL(route.request().url()).pathname);
    return json(route, { message: 'blocked by the test' }, 500);
  });
  await page.route(/\/rest\/v1\/money_accounts\?/, (route) => json(route, ACCOUNTS));
  await page.route(/\/rest\/v1\/money_categories\?/, (route) => json(route, CATEGORIES));
  await page.route(/\/rest\/v1\/rpc\/money_dashboard/, (route) => json(route, { sales: { sales: 120000, orders: 40 }, summary: { profit: { sales: 120000 } } }));
  await page.route(/\/rest\/v1\/rpc\/owner_use_entries/, (route) =>
    json(route, [
      {
        entry_id: '00000000-0000-4000-8155-0000000000e1',
        write_date: dhakaDay(0).slice(0, 8) + '04',
        created_at: `${dhakaDay(0)}T04:00:00Z`,
        note: null,
        total_cost: 640,
        created_by_username: 'admin',
        can_undo: false,
        lines: [{ label: 'Face wash', units: 1, unit: 'pc', packs: 1, cost: 640 }],
      },
    ])
  );
  await page.route(/\/rest\/v1\/money_movements\?/, (route) => {
    if (options.fail) return json(route, { message: 'The test made this read fail.' }, 500);
    const url = decodeURIComponent(route.request().url());
    const from = /entry_date=gte\.(\d{4}-\d{2}-\d{2})/.exec(url)?.[1] ?? '';
    const to = /entry_date=lte\.(\d{4}-\d{2}-\d{2})/.exec(url)?.[1] ?? '';
    return json(route, rows.filter((r) => String(r.entry_date) >= from && String(r.entry_date) <= to));
  });
}

async function open(page: Page, path: string, width: number, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 1050 });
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

async function noSideScroll(page: Page, width: number): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `no sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
}

/* --------------------------------------------------------------- database */

test('database: merged categories, totals and Balance check unchanged, locked month, undo, twice (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const body = (file: string) =>
    readFileSync(file, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/^BEGIN;$/m, '')
      .replace(/^COMMIT;$[\s\S]*$/m, '');
  const script = readFileSync('e2e/sql/fix-155.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{MIGRATION}}', () => body('supabase/migration-095-fix155-merge-categories.sql'))
    .replaceAll('{{UNDO}}', () => body('supabase/migration-095-fix155-merge-categories-undo.sql'));
  const output = await runSql(`BEGIN;\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(20);
});

/* ---------------------------------------------------------- Expenses page */

for (const width of [390, 1680] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`Expenses page: total, arrows, bars, ring, Month / Year, picking a category (${width}px, ${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      const thisMonth = dhakaDay(0).slice(0, 7);
      const aheadMonth = dhakaDay(9).slice(0, 7);
      await answerExpenses(page, sampleRows());
      await open(page, '/admin?tab=money&m=expenses', width, theme);
      await expect(page.locator('.adm-page-header__title')).toHaveText('Expenses', { timeout: 30_000 });
      const month = page.getByTestId('exp-month');
      await expect(month).toHaveText(monthName(thisMonth));
      await expect(page.getByTestId('money-expenses-total')).toBeVisible({ timeout: 30_000 });

      // Exactly one Add expense, and it is the page's one orange button.
      await expect(page.getByTestId('money-exp-add')).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Add expense' })).toHaveCount(1);
      await expect(page.getByLabel('Month', { exact: true })).toHaveCount(0);
      const orange = await page.evaluate(() => {
        const add = document.querySelector('[data-testid="money-exp-add"]');
        const colour = add ? getComputedStyle(add).backgroundColor : '';
        return [...document.querySelectorAll('.exp *')].filter((el) => getComputedStyle(el).backgroundColor === colour).length;
      });
      expect(orange, 'orange only on Add expense').toBe(1);

      // The comparison and "out of every ৳100 sold".
      await expect(page.getByTestId('exp-compare')).toContainText(/more than the same days of|less than the same days of|Same as/);
      await expect(page.getByTestId('money-expenses-total')).toContainText('Out of every ৳100 sold');
      // Owner use is an entry with no money entry to open.
      await expect(page.getByTestId('money-expenses-owner-use')).toContainText('Owner use (products)');

      // Bars: the whole year, plus next year's month that already holds an entry.
      const bars = page.getByTestId('exp-bars').locator('.exp-bar');
      await expect(bars).toHaveCount(aheadMonth.slice(0, 4) !== thisMonth.slice(0, 4) ? 13 : 12);
      await expect(page.locator('.exp-bar.is-on')).toHaveAttribute('aria-label', new RegExp(`^${monthName(thisMonth)}`));

      // Where you can cut: repeated Materials and the two subscriptions; never Salaries.
      const tips = page.getByTestId('exp-tips');
      await expect(tips).toContainText('Subscriptions (Ai / Services)');
      await expect(tips).toContainText(/bills in \d+ days?\./);
      await expect(tips).not.toContainText('Salaries');
      await noSideScroll(page, width);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/expenses-${width}-${theme}.png`, fullPage: true });

      // Picking a category filters the entries; Show all brings them back.
      const all = await page.getByTestId('money-expenses').locator('.exp-row').count();
      await page.getByTestId('exp-shares').getByRole('button', { name: /^Materials/ }).click();
      await expect(page.locator('.exp-list h2')).toHaveText('Materials');
      const rows = page.getByTestId('money-expenses').locator('.exp-row');
      await expect(rows).toHaveCount(3);
      await page.screenshot({ path: `${SHOTS}/expenses-picked-${width}-${theme}.png`, fullPage: true });
      await page.getByRole('button', { name: 'Show all' }).click();
      await expect(rows).toHaveCount(all);

      // Month / Year switches the ring's numbers.
      const shares = page.getByTestId('exp-shares');
      const monthShares = await shares.innerText();
      await page.getByRole('button', { name: 'Year', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Year', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(shares).not.toHaveText(monthShares);
      await page.screenshot({ path: `${SHOTS}/expenses-year-${width}-${theme}.png`, fullPage: true });

      // The arrows: back one month (address replaced, so Back leaves in one
      // step), then a bar back to this month, then ahead to the advance month.
      await page.getByRole('button', { name: 'Previous month' }).click();
      await expect(month).toHaveText(monthName(shift(thisMonth, -1)));
      await expect(page).toHaveURL(new RegExp(`id=${shift(thisMonth, -1)}`));
      await expect(page.getByTestId('exp-compare')).not.toContainText('same days');
      await page.locator('.exp-bar.is-on').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      if (shift(thisMonth, -1).slice(0, 4) === thisMonth.slice(0, 4)) {
        await page.getByRole('button', { name: new RegExp(`^${monthName(thisMonth)}:`) }).click();
      } else {
        // January: last month's page shows last year's bars, so a bar of that
        // year is tapped, then the arrow crosses into this year (Fix 178).
        await page.getByRole('button', { name: new RegExp(`^${monthName(shift(thisMonth, -2))}:`) }).click();
        await expect(month).toHaveText(monthName(shift(thisMonth, -2)));
        await page.getByRole('button', { name: 'Next month' }).click();
        await page.getByRole('button', { name: 'Next month' }).click();
      }
      await expect(month).toHaveText(monthName(thisMonth));
      if (aheadMonth !== thisMonth) {
        await page.getByRole('button', { name: 'Next month' }).click();
        await expect(month).toHaveText(monthName(aheadMonth));
        await expect(page.getByTestId('exp-compare')).toHaveText('Paid ahead of time');
        await expect(page.getByTestId('money-expenses')).toContainText('dated ahead');
        await page.screenshot({ path: `${SHOTS}/expenses-ahead-${width}-${theme}.png`, fullPage: true });
        // Next stops at the last month an expense may be dated in (60 days ahead).
        const next = page.getByRole('button', { name: 'Next month' });
        const lastMonth = dhakaDay(60).slice(0, 7);
        for (let m = aheadMonth; m < lastMonth; m = shift(m, 1)) await next.click();
        await expect(month).toHaveText(monthName(lastMonth));
        await expect(next).toBeDisabled();
      }
      await noSideScroll(page, width);

      // Tapping an entry opens it; Back lands on the same month.
      await page.goto(`/admin?tab=money&m=expenses&id=${thisMonth}`);
      await expect(page.getByTestId('money-expenses')).toBeVisible({ timeout: 30_000 });
      const shownMonth = await month.innerText();
      await page.getByTestId('money-expenses').locator('button.exp-row').first().click();
      await expect(page.locator('.adm-page-header__title')).toHaveText('Money entry', { timeout: 30_000 });
      await page.goBack();
      await expect(page.getByTestId('exp-month')).toHaveText(shownMonth, { timeout: 30_000 });
    });
  }
}

test('Expenses page: an empty month, a 7-digit total, a load error (390px and 1680px)', async ({ page }) => {
  test.setTimeout(120_000);
  const thisMonth = dhakaDay(0).slice(0, 7);
  const lastYear = `${Number(thisMonth.slice(0, 4)) - 1}-03`;
  await answerExpenses(page, [movement(`${thisMonth}-01`, 1234567.5, 'Shipping Cost', 'A whole container from Sydney, every product of the season')]);
  for (const width of [390, 1680]) {
    await open(page, `/admin?tab=money&m=expenses&id=${lastYear}`, width, 'light');
    await expect(page.getByTestId('exp-month')).toHaveText(monthName(lastYear), { timeout: 30_000 });
    await expect(page.getByText(`No expenses in ${monthName(lastYear)}.`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Nothing spent yet.')).toBeVisible();
    await expect(page.getByText(`Nothing stands out in ${monthName(lastYear)}.`)).toBeVisible();
    await noSideScroll(page, width);
    await page.screenshot({ path: `${SHOTS}/expenses-empty-${width}.png`, fullPage: true });

    await page.goto(`/admin?tab=money&m=expenses&id=${thisMonth}`);
    const total = page.locator('.exp-total__big');
    // ৳12,34,567.50 plus the made-up owner use of ৳640.
    await expect(total).toHaveText('৳12,35,207.50', { timeout: 30_000 });
    // The big number stays inside its card.
    const [box, card] = [await total.boundingBox(), await page.getByTestId('money-expenses-total').boundingBox()];
    expect(box && card && box.x + box.width <= card.x + card.width + 1).toBe(true);
    await noSideScroll(page, width);
    await page.screenshot({ path: `${SHOTS}/expenses-7-digits-${width}.png`, fullPage: true });
  }
  // A bad month in the address falls back to this month.
  await page.goto('/admin?tab=money&m=expenses&id=2026-13');
  await expect(page.getByTestId('exp-month')).toHaveText(monthName(thisMonth), { timeout: 30_000 });

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await answerExpenses(page, [], { fail: true });
  await page.goto('/admin?tab=money&m=expenses');
  await expect(page.getByText('Could not load')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('The test made this read fail.')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/expenses-error-1680.png` });
});

/* ------------------------------------------------- Part B: one Expenses page */

test('every expense button opens the Expenses page (Home, Money)', async ({ page }) => {
  test.setTimeout(120_000);
  const thisMonth = dhakaDay(0).slice(0, 7);
  // Home reads the live shop (reads only); the Expenses page gets made-up entries.
  await open(page, '/admin', 1440, 'light');
  // Home → Add entry → Expense.
  await page.getByTestId('home-add-entry').click({ timeout: 30_000 });
  const expense = page.getByTestId('home-add-expense');
  await expect(expense).toHaveAttribute('href', /tab=money&m=expenses$/);
  await expect(expense).toContainText('See, add or upload expenses');
  await page.keyboard.press('Escape');
  // Home → the Expenses card: this month's Expenses page.
  const card = page.getByTestId('dash-expenses');
  await expect(card).toHaveAttribute('href', `/admin?tab=money&m=expenses&id=${thisMonth}`, { timeout: 30_000 });
  await answerExpenses(page, sampleRows());
  await card.click();
  await expect(page.getByTestId('exp-month')).toHaveText(monthName(thisMonth), { timeout: 30_000 });

  // Money page: "Expenses" beside Add money, no Expenses row below.
  await page.goto('/admin?tab=money');
  const button = page.getByTestId('money-add-expense');
  await expect(button).toHaveText('Expenses', { timeout: 30_000 });
  await expect(page.locator('.adm-row__label', { hasText: /^Expenses$/ })).toHaveCount(0);
  await expect(page.locator('.adm-row__label', { hasText: /^Expense categories$/ })).toHaveCount(1);
  await button.click();
  await expect(page).toHaveURL(/m=expenses/);
  await expect(page.locator('.adm-page-header__title')).toHaveText('Expenses', { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/money-to-expenses-1440.png` });
});

/* ------------------------------------------------------- Part D: photos */

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('Add product: 9 photos upload one at a time as soon as they are picked; Save waits ("Finishing photos…") and uses the newest list', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  // Storage uploads are answered here (slowly, to see them one at a time);
  // a delete is answered too. Nothing reaches Storage.
  const uploads: string[] = [];
  const deletes: string[] = [];
  let active = 0;
  let mostAtOnce = 0;
  await page.route(/\/storage\/v1\/object\/(?!public\/|sign\/|list\/|info\/)/, async (route) => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      deletes.push(req.postData() ?? '');
      return json(route, []);
    }
    if (req.method() !== 'POST' && req.method() !== 'PUT') return route.fallback();
    active += 1;
    mostAtOnce = Math.max(mostAtOnce, active);
    uploads.push(new URL(req.url()).pathname);
    await new Promise((r) => setTimeout(r, 250));
    active -= 1;
    return json(route, { Key: 'product-images/test', Id: 'e2e' });
  });
  // The product save is refused here (so nothing is saved) and its photo list kept.
  const saved: { image_urls?: string[] }[] = [];
  await page.route(/\/rest\/v1\/products(\?|$)/, async (route) => {
    const req = route.request();
    if (req.method() === 'GET' || req.method() === 'HEAD') return route.fallback();
    saved.push(JSON.parse(req.postData() ?? '{}') as { image_urls?: string[] });
    return json(route, { message: 'refused by the test' }, 400);
  });
  await page.route(/\/rest\/v1\/(?!products)[a-z_]+(\?|$)/, async (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD') return route.fallback();
    realWrites.push(`${method} ${route.request().url()}`);
    return route.abort();
  });
  await useSessionInPage(page, admin);
  await page.goto('/admin/products/new');
  const input = page.getByLabel('Choose product image files');
  await expect(input).toBeAttached({ timeout: 30_000 });

  await input.setInputFiles(Array.from({ length: 9 }, (_, i) => ({ name: `photo-${i + 1}.png`, mimeType: 'image/png', buffer: TINY_PNG })));
  // They start at once, without Save; typing works meanwhile.
  await expect(page.getByTestId('image-uploader-progress')).toBeVisible({ timeout: 10_000 });
  await page.locator('#pf-name').fill('E2E F155 nine photos');
  await page.locator('#pf-retail').fill('100');
  await page.screenshot({ path: `${SHOTS}/photos-uploading-390.png` });
  // Remove the 9th (still waiting): it never comes back.
  await page.getByRole('button', { name: 'Remove image 9' }).click({ force: true });
  await expect(page.locator('[data-testid^="image-uploader-"][data-image-id]')).toHaveCount(8);

  // Save while photos are still going.
  const save = page.locator('button:visible', { hasText: /^(Add product|Finishing photos…)$/ }).first();
  await save.click();
  await expect(page.locator('button:visible', { hasText: 'Finishing photos…' }).first()).toBeVisible();
  expect(saved).toHaveLength(0);

  // It saves by itself once the photos are done, with the 8 photos in tile order.
  await expect.poll(() => saved.length, { timeout: 60_000 }).toBe(1);
  await expect(page.getByTestId('image-uploader-done')).toHaveCount(8);
  expect(mostAtOnce, 'one upload at a time').toBe(1);
  expect(uploads.length).toBe(16); // 8 photos, large + card each
  expect(saved[0].image_urls).toHaveLength(8);
  const uploadedLarge = uploads.filter((u) => !u.includes('/card/')).map((u) => u.split('/').pop());
  expect(saved[0].image_urls?.map((u) => u.split('/').pop())).toEqual(uploadedLarge);
  await page.screenshot({ path: `${SHOTS}/photos-done-390.png` });

  // Removing an uploaded (unsaved) photo deletes both of its files.
  await page.getByRole('button', { name: 'Remove image 8' }).click({ force: true });
  await expect.poll(() => deletes.length).toBeGreaterThanOrEqual(1);
  expect(deletes.join(' ')).toContain('/card/');
});
