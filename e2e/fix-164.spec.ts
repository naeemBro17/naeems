import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 164: every way stock can move (order creation, status path, Edit
// order on every status, cancel / return / delete / reopen, waiting lines,
// lots, pack units, the last unit, Inventory mode Off), with six
// invariants checked after every step. The database rules run in
// e2e/sql/fix-164.sql (one transaction, always rolled back, made-up
// products and orders only, no real order number used up).

test('Stock is right after every step of every stock path (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL || !E2E_EMAIL, 'Needs the admin and customer test accounts in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after it has been run.
  const migration = readFileSync('supabase/migration-099-fix164-lot-row-removed-keeps-sales.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
    .replace(/^SELECT 'Fix 164 update done' AS result;$/m, '');
  const script = readFileSync('e2e/sql/fix-164.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(600);
});

/* --------------------------------------------- the screens (read only) */

// Every write is blocked (a write fails the test). The made-up products are
// added to the product list in the browser only; the owed units, the pack
// sizes and the stock gaps are answered by the test, never by the live shop.
// Frames go to the computer's temp folder (never committed).

const FRAMES = join(tmpdir(), 'fix-164-frames');
const MINUS = '−';
const F164 = {
  serum: '00000000-0000-4000-8000-0000000164a1',
  cream: '00000000-0000-4000-8000-0000000164a2',
  small: '00000000-0000-4000-8000-0000000164b1',
  big: '00000000-0000-4000-8000-0000000164b2',
  order: '00000000-0000-4000-8000-0000000164d1',
};

let admin: TestSession;
const realWrites: string[] = [];

const reply = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  headers: { 'Access-Control-Allow-Origin': '*' },
  body: JSON.stringify(body),
});

async function prepare(page: Page, gaps: unknown[]): Promise<void> {
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
  await page.route(/\/rest\/v1\/rpc\/(admin_create_order|admin_edit_order|inventory_save_lot|admin_set_order_status)/, (route: Route) => {
    realWrites.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
  // Owed: 3 of the serum (no options), 2 of the cream's 30 ml option.
  await page.route(/\/rest\/v1\/stock_shortfalls\b/, (route: Route) =>
    route.fulfill(
      reply([
        { product_id: F164.serum, variant_id: null, units: 3 },
        { product_id: F164.cream, variant_id: F164.small, units: 2 },
      ])
    )
  );
  await page.route(/\/rest\/v1\/rpc\/inventory_pack_units\b/, (route: Route) =>
    route.fulfill(
      reply([
        { product_id: F164.serum, variant_id: null, stock_unit: 'pcs', pack_size: 1 },
        { product_id: F164.cream, variant_id: F164.small, stock_unit: 'pcs', pack_size: 1 },
      ])
    )
  );
  await page.route(/\/rest\/v1\/rpc\/inventory_stock_gaps\b/, (route: Route) => route.fulfill(reply(gaps)));
  await page.route(/\/rest\/v1\/rpc\/live_campaigns\b/, (route: Route) => route.fulfill(reply([])));
  await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json()) as Record<string, unknown>[];
    const base = rows[0] ?? {};
    const make = (over: Record<string, unknown>) => ({
      ...base,
      image_url: null,
      image_urls: [],
      image_urls_thumb: [],
      is_active: true,
      offer_price: null,
      wholesale_price: null,
      region: '',
      size: '',
      keep_selling: true,
      ...over,
    });
    rows.unshift(
      make({ id: F164.serum, name: 'F164 Owed Serum', slug: 'f164-owed-serum', retail_price: 900, stock_quantity: 0, stock_status: 'out_of_stock' }),
      make({ id: F164.cream, name: 'F164 Option Cream', slug: 'f164-option-cream', retail_price: 700, stock_quantity: 1, stock_status: 'in_stock', size: '15 ml' })
    );
    await route.fulfill({ response, json: rows });
  });
  await page.route(/\/rest\/v1\/product_variants_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json()) as Record<string, unknown>[];
    const option = (id: string, size: string, stock: number, sort: number) => ({
      id,
      product_id: F164.cream,
      region: 'AU',
      size,
      retail_price: 800 + sort * 100,
      offer_price: null,
      wholesale_price: null,
      has_wholesale: false,
      in_stock: stock > 0,
      stock_quantity: stock,
      image_url: null,
      note: null,
      source_product_id: null,
      sort_order: sort,
      created_at: '2026-01-01T00:00:00Z',
    });
    await route.fulfill({ response, json: [...rows, option(F164.small, '30 ml', 0, 1), option(F164.big, '90 ml', 4, 2)] });
  });
  await useSessionInPage(page, admin);
}

async function frame(page: Page, name: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll at phone width').toBeLessThanOrEqual(1);
  await page.screenshot({ path: join(FRAMES, name) });
}

test.describe('Fix 164 screens', () => {
  test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
  test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

  test.beforeAll(async () => {
    mkdirSync(FRAMES, { recursive: true });
    admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
  });

  test('New order product search: a minus stock for a product sold without stock, each option with its own stock (360 px)', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 780 });
    await prepare(page, []);
    await page.goto('/admin/orders/new');
    await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 60_000 });
    await page.getByLabel('Search products').fill('F164 Owed');
    const serum = page.getByTestId('manual-product-result').filter({ hasText: 'F164 Owed Serum' }).first();
    await expect(serum).toBeVisible({ timeout: 20_000 });
    await expect(serum.getByTestId('manual-product-stock')).toHaveText(`${MINUS}3 pcs`);
    const box = await serum.boundingBox();
    expect(box?.height ?? 999, 'the row stays at one or two lines').toBeLessThan(90);
    await frame(page, 'new-order-search-minus-360.png');
    await serum.screenshot({ path: join(FRAMES, 'new-order-search-row-360.png') });

    await page.getByLabel('Search products').fill('F164 Option');
    await page.getByTestId('manual-product-result').filter({ hasText: 'F164 Option Cream' }).first().click();
    const picker = page.getByTestId('manual-option-picker');
    await expect(picker).toBeVisible();
    const rows = picker.getByTestId('manual-option');
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: '15 ml' })).toContainText('stock 1');
    await expect(rows.filter({ hasText: '30 ml' }).getByTestId('manual-option-minus')).toHaveText(`stock ${MINUS}2 pcs`);
    await expect(rows.filter({ hasText: '90 ml' })).toContainText('stock 4');
    await frame(page, 'new-order-size-picker-360.png');
  });

  test('Stock check lists a line with units in no lot and not waiting; Home shows a Stock check row that opens it', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 780 });
    const gaps = [
      {
        kind: 'line',
        order_id: F164.order,
        order_number: 'NM-16401',
        order_status: 'delivered',
        product_id: F164.serum,
        variant_id: null,
        label: 'F164 Owed Serum',
        missing: 1,
        unit: 'pcs',
        shop_number: null,
        lot_number: null,
      },
      {
        kind: 'shop',
        order_id: null,
        order_number: null,
        order_status: null,
        product_id: F164.cream,
        variant_id: null,
        label: 'F164 Option Cream',
        missing: null,
        unit: 'pcs',
        shop_number: 2,
        lot_number: 1,
      },
    ];
    await prepare(page, gaps);
    await page.route(/\/rest\/v1\/rpc\/inventory_stock_check\b/, (route: Route) => route.fulfill(reply([])));
    await page.goto('/admin');
    const row = page.getByTestId('home-stockcheck-row');
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toHaveText('Stock check lines to look at');
    await row.click();
    await expect(page).toHaveURL(/inv=check/);
    const list = page.getByTestId('inv-stock-gaps');
    await expect(list).toBeVisible({ timeout: 20_000 });
    const gap = list.getByTestId('inv-gap-row');
    await expect(gap).toHaveCount(1);
    await expect(gap).toContainText('NM-16401 · F164 Owed Serum');
    await expect(gap).toContainText('1 pcs missing · delivered');
    await expect(gap).toHaveAttribute('href', '/admin/orders/NM-16401');
    await frame(page, 'stock-check-gaps-360.png');
  });

  test('Home has no Stock check row when the list is empty', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    let reads = 0;
    await prepare(page, []);
    await page.route(/\/rest\/v1\/rpc\/inventory_stock_gaps\b/, (route: Route) => {
      reads += 1;
      return route.fulfill(reply([]));
    });
    await page.goto('/admin');
    await expect(page.locator('.adm-home')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect(page.getByTestId('home-stockcheck-row')).toHaveCount(0);
  });
});
