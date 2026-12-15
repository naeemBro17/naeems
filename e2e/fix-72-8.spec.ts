import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';

// Fix 72.8: merge two products into one.
//
// The database part (e2e/sql/fix-72-8.sql) is one transaction that is always
// rolled back, with made-up products only. The admin screens run against
// the live product list, but the two products, the preview and the merge
// are answered in this test browser: nothing is written to Supabase.

test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

const SHOTS = 'reports/fix-72-8-screens';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/* ------------------------------------------------------------- database */

test('database: merge moves every row, adds stock, deletes the copy, refuses the wrong cases (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after Naeem has run it.
  // Fix 93's migration-087 follows it: the merge as it is now.
  const migration = ['supabase/migration-066-fix72-8.sql', 'supabase/migration-087-fix93-merge-photos-shortfalls.sql']
    .map((file) => readFileSync(file, 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, ''))
    .join('\n');
  const script = readFileSync('e2e/sql/fix-72-8.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});

/* ---------------------------------------------------------------- admin */

const EMPTY = '00000000-0000-0000-0000-000000000000';
const COPY_ID = '00000000-0000-4000-8000-0000000728a1';

async function phone(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
}

/** Any database write no mock answered fails the test. */
async function noWrites(page: Page): Promise<string[]> {
  const blocked: string[] = [];
  await page.route(/\/rest\/v1\//, async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const isRead = method === 'GET' || method === 'HEAD' || (method === 'POST' && req.url().includes('/rpc/'));
    if (isRead) return route.fallback();
    blocked.push(`${method} ${req.url()}`);
    return route.abort();
  });
  return blocked;
}

/** The SQL not run yet: the database does not know the function. */
async function notRun(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/admin_merge_products/, (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }) })
  );
}

interface LiveRow {
  id: string;
  name: string;
}

/**
 * The SQL run (answered here): the preview counts and the merge itself,
 * which is recorded, never sent. The live list gets a hidden ৳0 copy of
 * `real` with no photo (this browser only) until the merge is answered.
 */
async function mergeRun(page: Page, real: LiveRow, copyName: string): Promise<Record<string, unknown>[]> {
  const merges: Record<string, unknown>[] = [];
  await page.route(/\/rest\/v1\/rpc\/admin_merge_products_preview/, async (route) => {
    const body = route.request().postDataJSON() as { p_source: string };
    const json = body.p_source === EMPTY ? null : { order_lines: 3, old_sales: 5, lots: 1, stock: 0, wishlist: 2 };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
  });
  await page.route(/\/rest\/v1\/rpc\/admin_merge_products(\?|$)/, async (route) => {
    merges.push(route.request().postDataJSON() as Record<string, unknown>);
    // Fix 93: the answer says what moved (photos, filled lines too).
    const answer = {
      moved: { order_items: 3, lot_items: 1, old_sales: 5, wishlist_items: 2, photos: 2, shortfall_units_filled: 1 },
      stock: [],
      filled: [{ order_number: 'NM-E2E-1', units: 1, lot: 'L-E2E' }],
    };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
  });
  await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json().catch(() => null)) as Record<string, unknown>[] | null;
    if (!Array.isArray(rows)) return route.fulfill({ response });
    const base = rows.find((r) => r.id === real.id);
    if (!base || merges.length > 0) return route.fulfill({ response, json: rows });
    const copy = {
      ...base,
      id: COPY_ID,
      sku: 'E2E-F728-COPY',
      slug: 'e2e-f728-copy',
      name: copyName,
      retail_price: 0,
      offer_price: null,
      image_url: null,
      image_urls: [],
      image_urls_thumb: [],
      is_active: false,
      is_featured: false,
    };
    await route.fulfill({ response, json: [...rows, copy] });
  });
  return merges;
}

/** A live product with no options (the merge sheet then needs no picks). */
async function liveProductWithoutOptions(): Promise<LiveRow> {
  const res = await select<LiveRow[]>(null, 'products_view?select=id,name&is_active=eq.true&order=name.asc&limit=60');
  const variants = await select<{ product_id: string }[]>(null, 'product_variants_view?select=product_id');
  const withOptions = new Set((variants.data ?? []).map((v) => v.product_id));
  const rows = (res.data ?? []).filter((p) => !withOptions.has(p.id) && /^[A-Za-z]/.test(p.name));
  expect(rows.length).toBeGreaterThan(0);
  return rows[0];
}

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-390-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
}

test('admin: before the SQL is run, no Merge item and no Possible duplicates (and no error)', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  await notRun(page);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=products');
  const row = page.getByTestId('product-row').first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole('button', { name: /^Actions for / }).click();
  const items = (await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
  expect(items[items.length - 1]).toBe('Delete');
  expect(items).not.toContain('Merge into another product…');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More actions for Products' }).click();
  await expect(page.getByRole('menuitem', { name: 'Make images light' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Possible duplicates' })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test('admin: Possible duplicates → Merge (copy deleted, real kept), preview, Delete-style confirm; the row menu item sits above Delete', async ({ page }) => {
  test.setTimeout(120_000);
  await phone(page);
  const blocked = await noWrites(page);
  const real = await liveProductWithoutOptions();
  const copyName = real.name.toLowerCase();
  const merges = await mergeRun(page, real, copyName);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=products');
  await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 30_000 });

  // The row ⋮: Merge right above Delete.
  await page.getByRole('button', { name: `Actions for ${real.name}`, exact: true }).click();
  const items = (await page.getByRole('menu').getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
  expect(items.slice(-2)).toEqual(['Merge into another product…', 'Delete']);
  await page.getByRole('menuitem', { name: 'Merge into another product…' }).click();
  const sheet = page.getByTestId('merge-sheet');
  await expect(sheet).toBeVisible();
  // Same-name products are offered first: the copy is there.
  await expect(sheet.getByTestId('merge-results')).toContainText(copyName);
  await page.waitForTimeout(300);
  await shoot(page, 'merge-pick-target');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);

  // Top ⋮ → Possible duplicates.
  await page.getByRole('button', { name: 'More actions for Products' }).click();
  await page.getByRole('menuitem', { name: 'Possible duplicates' }).click();
  const dups = page.getByTestId('duplicates-sheet');
  await expect(dups).toBeVisible();
  const group = dups.getByTestId('duplicate-group').filter({ hasText: copyName });
  await expect(group).toHaveCount(1);
  // The real one (photo, price) is kept; the copy has the Merge button.
  const kept = group.locator('.adm-merge__card').first();
  await expect(kept).toContainText('kept');
  await expect(kept.locator('b')).toHaveText(real.name);
  await group.scrollIntoViewIfNeeded();
  await shoot(page, 'possible-duplicates');
  await group.getByRole('button', { name: 'Merge' }).click();

  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('merge-target')).toContainText(real.name);
  await expect(sheet.getByTestId('merge-preview')).toHaveText(
    `This moves 3 order lines, 5 old sales, 1 lot, 0 stock, 2 wishlist saves to ${real.name}. ${copyName} will be deleted.`
  );
  // Neutral: the Merge button is not orange.
  const bg = await sheet.getByTestId('merge-go').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe('rgb(255, 122, 69)');
  await page.waitForTimeout(300);
  await shoot(page, 'merge-sheet');

  await sheet.getByTestId('merge-go').click();
  const confirm = page.getByRole('dialog', { name: 'Merge products?' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('This cannot be undone.');
  await shoot(page, 'merge-confirm');
  await confirm.getByRole('button', { name: 'Merge' }).click();
  await expect.poll(() => merges.length).toBe(1);
  expect(merges[0]).toEqual({ p_source: COPY_ID, p_target: real.id, p_option_map: {} });
  // Fix 93: a summary of what moved, until Done (no toast over it).
  const summary = page.getByTestId('merge-summary');
  await expect(summary).toBeVisible();
  await expect(summary.locator('.adm-merge__done-name')).toHaveText(real.name);
  await expect(page.getByText(`Merged into ${real.name}`)).toHaveCount(0);
  await expect(summary).toContainText('Moved 3 order lines, 1 lot line, 5 old sales, 2 wishlist saves.');
  await expect(summary).toContainText('Added 2 photos.');
  await expect(summary).toContainText('NM-E2E-1: 1 unit sold without stock, now taken from L-E2E.');
  const doneBg = await summary.getByTestId('merge-done').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(doneBg).not.toBe('rgb(255, 122, 69)');
  await page.waitForTimeout(300);
  await shoot(page, 'merge-summary');
  await summary.getByTestId('merge-done').click();
  await expect(summary).toHaveCount(0);
  await expect(sheet).toHaveCount(0);
  // Back on Possible duplicates: the copy is gone from the list.
  await expect(dups.getByTestId('duplicate-group').filter({ hasText: copyName })).toHaveCount(0);
  expect(blocked).toEqual([]);
});
