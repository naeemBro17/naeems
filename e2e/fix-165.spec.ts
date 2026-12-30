import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, Request, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, SUPABASE_URL } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { useLiveShopReads } from './helpers/shopReadCache';

// Fix 165: "Save changes" on Edit order. The save itself (admin_edit_order)
// is answered by the test and every other write is blocked (a write fails
// the test): no real order, payment, lot, expense or photo is changed. The
// order and the products are read from the live shop, read only.
//
// FIX165_MEASURE=1 also runs the two timing runs (real reads, nothing
// cached) and writes their numbers to the computer's temp folder.

let admin: TestSession;
const realWrites: string[] = [];

interface OrderPick {
  orderNumber: string;
  orderId: string;
  lines: { product_id: string | null; variant_id: string | null; product_name: string }[];
  addName: string;
  addId: string;
}
let pick: OrderPick | null = null;

/** A recent open order with two or more lines, and a product without options that is not on it. */
async function findOrder(token: string): Promise<OrderPick | null> {
  const orders = await select<{ id: string; order_number: string; order_items: OrderPick['lines'] }[]>(
    token,
    'orders?select=id,order_number,order_items(product_id,variant_id,product_name)&status=in.(pending,confirmed)&order=created_at.desc&limit=20'
  );
  const order = (orders.data ?? []).find((o) => o.order_items.length >= 2 && o.order_items.every((i) => i.product_id));
  if (!order) return null;
  const products = await select<{ id: string; name: string }[]>(token, 'products_view?select=id,name&is_active=eq.true&order=updated_at.desc&limit=60');
  const options = await select<{ product_id: string }[]>(token, 'product_variants_view?select=product_id');
  const withOptions = new Set((options.data ?? []).map((o) => o.product_id));
  const onOrder = new Set(order.order_items.map((i) => i.product_id));
  const names = new Set(order.order_items.map((i) => i.product_name));
  const add = (products.data ?? []).find((p) => !withOptions.has(p.id) && !onOrder.has(p.id) && !names.has(p.name) && p.name.length >= 8);
  if (!add) return null;
  return { orderNumber: order.order_number, orderId: order.id, lines: order.order_items, addName: add.name, addId: add.id };
}

/** Blocks every write; answers the order save with success. */
async function prepare(page: Page): Promise<{ saves: unknown[] }> {
  const saves: unknown[] = [];
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
  const writeRpc =
    /\/rest\/v1\/rpc\/(admin_create_order|admin_set_|admin_mark_|admin_delete_order|admin_cancel|admin_move|add_order_payment|apply_store_wallet|inventory_save|steadfast)/;
  await page.route(writeRpc, (route: Route) => {
    realWrites.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
  await page.route(/\/rest\/v1\/rpc\/admin_edit_order\b/, async (route: Route) => {
    saves.push(route.request().postDataJSON() as unknown);
    // The real call takes about 0.25 s from Dhaka; the answer is empty.
    await new Promise((resolve) => setTimeout(resolve, 250));
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  // Steadfast (tracking, fraud check, …) is never called: the test answers "nothing".
  await page.route(/\/functions\/v1\//, (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{}' });
  });
  await useSessionInPage(page, admin);
  return { saves };
}

interface Seen {
  name: string;
  query: string;
  start: number;
  end: number | null;
}

/** Every Supabase database request from now on, with start / end times (ms). */
function watch(page: Page): { seen: Seen[]; since: () => number } {
  const seen: Seen[] = [];
  const byRequest = new Map<Request, Seen>();
  let t0 = Date.now();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!request.url().startsWith(SUPABASE_URL) || request.method() === 'OPTIONS') return;
    if (!url.pathname.startsWith('/rest/v1/')) return;
    const row: Seen = { name: url.pathname.replace('/rest/v1/', ''), query: url.search, start: Date.now() - t0, end: null };
    seen.push(row);
    byRequest.set(request, row);
  });
  const done = (request: Request) => {
    const row = byRequest.get(request);
    if (row && row.end === null) row.end = Date.now() - t0;
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return {
    seen,
    since: () => {
      seen.splice(0);
      t0 = Date.now();
      return t0;
    },
  };
}

/** How many times each read was made. */
function counts(seen: Seen[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of seen) out[row.name] = (out[row.name] ?? 0) + 1;
  return out;
}

/** Requests that started while none was open = one more "wave" waited for. */
function waves(seen: Seen[], until: number): number {
  const rows = seen.filter((r) => r.start <= until).sort((a, b) => a.start - b.start);
  let count = 0;
  let openUntil = -1;
  for (const row of rows) {
    if (row.start > openUntil) count += 1;
    openUntil = Math.max(openUntil, row.end ?? row.start);
  }
  return count;
}

async function openEdit(page: Page, orderNumber: string): Promise<void> {
  await page.goto(`/admin/orders/${encodeURIComponent(orderNumber)}/edit`);
  await expect(page.getByTestId('edit-order-sheet')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('edit-order-item').first()).toBeVisible();
  // The edit page's own reads (the shop data, then the stock numbers) are
  // finished before Save, so none of them is counted as the save's.
  await page.waitForLoadState('networkidle');
}

/** Save, then wait until the order page shows the order again; ms from the tap. */
async function saveAndWait(page: Page, start: () => number): Promise<number> {
  const t0 = start();
  await page.getByRole('button', { name: 'Save changes' }).click();
  const orderPage = page.getByTestId('admin-order-page');
  await expect(orderPage).toBeVisible({ timeout: 30_000 });
  await expect(orderPage.getByRole('status', { name: 'Loading' })).toHaveCount(0, { timeout: 30_000 });
  await expect(orderPage.getByTestId('order-item').first()).toBeVisible({ timeout: 30_000 });
  return Date.now() - t0;
}

async function removeOneAddOne(page: Page, p: OrderPick): Promise<void> {
  const sheet = page.getByTestId('edit-order-sheet');
  await sheet.getByRole('button', { name: `Remove ${p.lines[0].product_name}` }).first().click();
  await sheet.getByLabel('Add a product').fill(p.addName.slice(0, 18));
  await sheet.locator('.edit-order__results').getByTestId('manual-product-result').filter({ hasText: p.addName }).first().click();
}

async function changeQuantity(page: Page, p: OrderPick): Promise<void> {
  const sheet = page.getByTestId('edit-order-sheet');
  await sheet.getByRole('button', { name: `Increase quantity of ${p.lines[0].product_name}` }).first().click();
}

const MEASURE_DIR = join(tmpdir(), 'fix-165-measure');
const FRAMES = join(tmpdir(), 'fix-165-frames');

test.describe('Fix 165: Save order changes', () => {
  test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
  test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

  test.beforeAll(async () => {
    admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
    pick = await findOrder(admin.accessToken);
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
  });

  for (const kind of ['remove-add', 'quantity'] as const) {
    test(`measure: ${kind} + Save (FIX165_MEASURE=1 only)`, async ({ page }) => {
      test.skip(process.env.FIX165_MEASURE !== '1', 'Timing run: only with FIX165_MEASURE=1.');
      test.setTimeout(150_000);
      test.skip(pick === null, 'No open order with two lines in the shop right now.');
      const p = pick as OrderPick;
      useLiveShopReads(page);
      await page.setViewportSize({ width: 390, height: 844 });
      const { saves } = await prepare(page);
      const net = watch(page);
      await openEdit(page, p.orderNumber);
      if (kind === 'remove-add') await removeOneAddOne(page, p);
      else await changeQuantity(page, p);
      const usableMs = await saveAndWait(page, net.since);
      const usableAt = usableMs;
      // Requests that start later than this are not part of the save.
      await page.waitForTimeout(4_000);
      expect(saves.length).toBe(1);
      const summary = {
        kind,
        usableMs,
        requestsUntilUsable: net.seen.filter((r) => r.start <= usableAt).length,
        requestsTotal: net.seen.length,
        wavesUntilUsable: waves(net.seen, usableAt),
        counts: counts(net.seen),
        timeline: net.seen.map((r) => `${r.start}-${r.end ?? '?'} ${r.name}${r.query.length > 80 ? `${r.query.slice(0, 80)}…` : r.query}`),
      };
      mkdirSync(MEASURE_DIR, { recursive: true });
      writeFileSync(join(MEASURE_DIR, `${process.env.FIX165_LABEL ?? 'run'}-${kind}.json`), JSON.stringify(summary, null, 2));
      console.log(`FIX165 ${kind}: usable after ${usableMs} ms, ${summary.requestsUntilUsable} requests until usable (${summary.requestsTotal} in all), ${summary.wavesUntilUsable} waves`);
    });
  }

  test('change quantity + Save: the product list is not read again in full, and every order page read happens once', async ({ page }) => {
    test.setTimeout(120_000);
    test.skip(pick === null, 'No open order with two lines in the shop right now.');
    const p = pick as OrderPick;
    await page.setViewportSize({ width: 390, height: 844 });
    const { saves } = await prepare(page);
    const net = watch(page);
    await openEdit(page, p.orderNumber);
    await changeQuantity(page, p);
    await saveAndWait(page, net.since);
    await page.waitForTimeout(2_500);
    expect(saves.length).toBe(1);
    expectOnlyOrderProducts(net.seen);
    expectEachReadOnce(net.seen);
  });

  test('remove one + add one + Save: the next Products list and order product search show the new stock', async ({ page }) => {
    test.setTimeout(150_000);
    test.skip(pick === null, 'No open order with two lines in the shop right now.');
    const p = pick as OrderPick;
    await page.setViewportSize({ width: 390, height: 844 });
    const { saves } = await prepare(page);
    // No "sold without stock" units: the plain stock numbers show.
    await page.route(/\/rest\/v1\/stock_shortfalls\b/, (route: Route) =>
      route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' })
    );
    // After the save the database would have new stock: the re-read of the
    // order's products answers 4321 for the added product (test only).
    let targeted = 0;
    await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
      const url = route.request().url();
      if (route.request().method() !== 'GET' || !/[?&]id=in\./.test(url)) return route.fallback();
      targeted += 1;
      const response = await route.fetch();
      const rows = (await response.json()) as Record<string, unknown>[];
      await route.fulfill({ response, json: rows.map((r) => (r.id === p.addId ? { ...r, stock_quantity: 4321, stock_status: 'in_stock' } : r)) });
    });
    const net = watch(page);
    await openEdit(page, p.orderNumber);
    await removeOneAddOne(page, p);
    await saveAndWait(page, net.since);
    // A frame of the order page just after the save (temp folder, never committed).
    mkdirSync(FRAMES, { recursive: true });
    await page.screenshot({ path: join(FRAMES, 'order-page-after-save-390.png') });
    await expect.poll(() => targeted, { timeout: 15_000 }).toBe(1);
    await page.waitForTimeout(1_500);
    expect(saves.length).toBe(1);
    expectOnlyOrderProducts(net.seen);
    expectEachReadOnce(net.seen);
    const asked = net.seen.find((r) => r.name === 'products_view')?.query ?? '';
    expect(decodeURIComponent(asked), 'the added product is read again').toContain(p.addId);
    expect(decodeURIComponent(asked), 'the removed product is read again').toContain(p.lines[0].product_id ?? '');

    // Inside the app (no page reload, so the shop data is not read again):
    // the Products list, then New order's product search.
    const go = (path: string) =>
      page.evaluate((to) => {
        window.history.pushState({}, '', to);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, path);
    await go(`/admin?tab=products&pq=${encodeURIComponent(p.addName)}`);
    const row = page.getByTestId('product-row').filter({ hasText: p.addName }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row).toContainText('4321 pcs');
    await go('/admin/orders/new');
    await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 20_000 });
    await page.getByLabel('Search products').fill(p.addName.slice(0, 18));
    const result = page.getByTestId('manual-product-result').filter({ hasText: p.addName }).first();
    await expect(result).toBeVisible({ timeout: 20_000 });
    await expect(result.getByTestId('manual-product-stock')).toHaveText('4321 in stock');
    expect(net.seen.filter((r) => r.name === 'products_view' && !/[?&]id=in\./.test(r.query)), 'the whole product list is never read again').toEqual([]);
  });
});

/** After the save: only the order's products and their options, nothing else of the shop's data. */
function expectOnlyOrderProducts(seen: Seen[]): void {
  for (const name of ['categories', 'brands', 'app_settings']) {
    expect(seen.filter((r) => r.name === name).length, `${name} is not read again after an order save`).toBe(0);
  }
  const products = seen.filter((r) => r.name === 'products_view');
  expect(products.length, 'one small read of the order\'s products').toBe(1);
  expect(products[0].query).toMatch(/[?&]id=in\./);
  const options = seen.filter((r) => r.name === 'product_variants_view');
  expect(options.length, 'one small read of their options').toBe(1);
  expect(options[0].query).toMatch(/[?&]product_id=in\./);
}

/** Every read of the order page once (orders: the order itself and the Orders badge list, two different reads). */
function expectEachReadOnce(seen: Seen[]): void {
  const repeated = Object.entries(counts(seen))
    .filter(([name, n]) => (name === 'orders' ? n > 2 : n > 1))
    .map(([name]) => seen.filter((r) => r.name === name).map((r) => `${r.start} ${name}${r.query}`));
  expect(repeated, 'no read is made twice for one screen').toEqual([]);
  const orderReads = seen.filter((r) => r.name === 'orders').map((r) => r.query);
  expect(new Set(orderReads).size, 'the two orders reads are different reads').toBe(orderReads.length);
  for (const name of ['rpc/admin_shopping_list', 'rpc/admin_list_profiles', 'rpc/admin_delete_lock_until']) {
    expect(seen.filter((r) => r.name === name).length, `${name} once`).toBe(1);
  }
}
