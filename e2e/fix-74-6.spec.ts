import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { isShopRead } from './helpers/shopReadRules';

// Fix 74.6: Universal Search on admin Home and the Sales history tab on
// Edit product. Supabase is over its Free egress limit, so every database
// call these pages make is answered here: the admin's own profile, the Home
// cards, the four search groups and the sales history. The only reads that
// are not answered here are the shop-wide ones (product list, options,
// categories, brands, settings): each one is read from Supabase at most once
// for this whole file and then answered from memory (the suite's shop-read
// cache empties itself on every database function it does not know, and
// this page calls several mocked ones). Any other call gets an empty answer
// and is listed, never sent to Supabase. Nothing is saved.

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test admin account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-74-6';
let admin: TestSession;
/** A real product id from the (cached) product list, so Edit product opens. */
let productId = '';
/** Calls no mock below expected: answered empty, reported at the end. */
const unexpected = new Set<string>();
/** Shop-wide reads, each fetched once for this file. */
const shopReads = new Map<string, { status: number; headers: Record<string, string>; body: Buffer }>();
let shopReadsLive = 0;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterAll(() => {
  console.log(`Fix 74.6 e2e: shop reads from Supabase: ${shopReadsLive} (each once), from memory after that.`);
  if (unexpected.size > 0) console.log(`Fix 74.6 e2e: answered empty (not mocked on purpose):\n  ${[...unexpected].join('\n  ')}`);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}

async function mockRpc(page: Page, fn: string, reply: unknown, status = 200): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  await page.route(new RegExp(`/rest/v1/rpc/${fn}(\\?|$)`), async (route: Route) => {
    calls.push((route.request().postDataJSON() ?? {}) as Record<string, unknown>);
    await route.fulfill(json(reply, status));
  });
  return calls;
}

/** A table read: an object for .single() reads, else a list. */
async function mockTable(page: Page, table: string, rows: unknown[]): Promise<void> {
  await page.route(new RegExp(`/rest/v1/${table}(\\?|$)`), async (route: Route) => {
    const accept = route.request().headers()['accept'] ?? '';
    if (accept.includes('vnd.pgrst.object')) {
      await route.fulfill(rows.length > 0 ? json(rows[0]) : json({ code: 'PGRST116', message: 'no rows', details: null, hint: null }, 406));
      return;
    }
    await route.fulfill(json(rows));
  });
}

/** Registered first, so every mock below wins over it. */
async function answerEverythingElse(page: Page): Promise<void> {
  await page.route(/\.supabase\.co\/rest\/v1\//, async (route: Route) => {
    const request = route.request();
    if (isShopRead(request.method(), request.url())) {
      const key = `${request.method()} ${request.url()}`;
      let saved = shopReads.get(key);
      if (!saved) {
        const response = await route.fetch();
        shopReadsLive += 1;
        saved = { status: response.status(), headers: response.headers(), body: await response.body() };
        if (response.ok()) shopReads.set(key, saved);
      }
      await route.fulfill({ status: saved.status, headers: saved.headers, body: saved.body });
      return;
    }
    const url = new URL(request.url());
    unexpected.add(`${request.method()} ${url.pathname}`);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      // "Function not found": every screen already copes with a database
      // update that has not been run.
      await route.fulfill(json({ code: 'PGRST202', message: 'Could not find the function (e2e mock)', details: null, hint: null }, 404));
      return;
    }
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      await route.fulfill(json({ code: '42501', message: 'e2e: nothing is saved', details: null, hint: null }, 403));
      return;
    }
    await route.fulfill(json([]));
  });
}

const PRODUCT_ROW = () => ({
  id: productId,
  name: 'Test Shampoo 250ml',
  image_url: null,
  retail_price: 890,
  stock_quantity: 42,
  option_count: 0,
});
const CUSTOMER_ROW = {
  customer_key: 'ph:01711000000',
  profile_id: null,
  full_name: 'Test Shanto',
  phone: '01711000000',
  alt_phone: null,
  division: 'Dhaka',
  district: 'Dhaka',
  thana: 'Mirpur',
  address_line: 'Road 1',
  order_count: 6,
  total_due: 0,
};
const ORDER_ROW = {
  id: '00000000-0000-4000-8000-000000009001',
  order_number: 'NM-9001',
  customer_name: 'Test Shanto',
  total: 2340,
  status: 'delivered',
  created_at: '2026-11-28T10:00:00Z',
};
const LOT_ROW = {
  id: '00000000-0000-4000-8000-000000000999',
  code: 'L-0999',
  lot_date: '2026-09-12',
  supplier: 'Test supplier',
  item_count: 3,
  units_total: 60,
  units_sold: 18,
};
const SALES_ROWS = [
  {
    order_item_id: '00000000-0000-4000-8000-0000000a0001',
    order_id: ORDER_ROW.id,
    order_number: 'NM-9001',
    order_status: 'delivered',
    created_at: '2026-11-28T10:00:00Z',
    customer_name: 'Test Shanto',
    variant_label: '250ml',
    quantity: 2,
    unit_price: 890,
    line_total: 1780,
    lot_codes: ['L-0999'],
  },
  {
    order_item_id: '00000000-0000-4000-8000-0000000a0002',
    order_id: '00000000-0000-4000-8000-000000009002',
    order_number: 'NM-9002',
    order_status: 'pending',
    created_at: '2026-12-01T06:00:00Z',
    customer_name: 'Test Rumi',
    variant_label: null,
    quantity: 1,
    unit_price: 890,
    line_total: 890,
    lot_codes: null,
  },
];

/** Every answer the admin Home, the search and Edit product need. */
async function mockAdmin(page: Page): Promise<void> {
  await answerEverythingElse(page);
  await mockTable(page, 'profiles', [
    { id: admin.userId, role: 'admin', status: 'approved', full_name: 'Test Admin', phone: null, created_at: '2026-01-01T00:00:00Z' },
  ]);
  await mockTable(page, 'staff_members', []);
  await mockRpc(page, 'staff_my_role', null);
  await mockRpc(page, 'admin_dashboard', {
    can_see_sales: true,
    low_stock_threshold: 5,
    today_orders: 0,
    today_total: 0,
    to_confirm: 0,
    on_the_way: 0,
    month_orders: 0,
    month_total: 0,
    low_stock: 0,
    reviews_pending: 0,
    wholesalers_pending: 0,
  });
  await mockRpc(page, 'money_dashboard', { code: 'XX000', message: 'e2e: money card error state', details: null, hint: null }, 500);
  await mockRpc(page, 'admin_customers_v3', []);
  await mockRpc(page, 'steadfast_unpaid_orders', []);
  await mockRpc(page, 'store_wallet_waiting', []);
  await mockRpc(page, 'admin_product_edit_info', []);
  await mockRpc(page, 'admin_search_orders', [ORDER_ROW]);
  await mockRpc(page, 'admin_search_lots', [LOT_ROW]);
  await mockRpc(page, 'admin_find_customers_v2', [CUSTOMER_ROW]);
  await mockRpc(page, 'admin_product_sales_history', SALES_ROWS);
  // The product row needs a real product id (read lazily, after Home loaded).
  await page.route(/\/rest\/v1\/rpc\/admin_search_products(\?|$)/, (route: Route) => route.fulfill(json([PRODUCT_ROW()])));
  // A real product id, from the product list the page reads (cached).
  page.on('response', async (response) => {
    if (productId || !/\/rest\/v1\/products_view\?/.test(response.url())) return;
    try {
      const body = (await response.json()) as { id?: string }[] | { id?: string };
      const first = Array.isArray(body) ? body[0] : body;
      if (first?.id) productId = first.id;
    } catch {
      // Not a list answer (a count or a HEAD): the next one will do.
    }
  });
}

async function openAdmin(page: Page, path: string, width: number, theme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await mockAdmin(page);
  await useSessionInPage(page, admin);
  await page.goto(path);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

async function openSearch(page: Page, query = 'sh'): Promise<void> {
  const box = page.getByTestId('universal-search');
  await expect(box).toBeVisible({ timeout: 20_000 });
  await box.getByRole('searchbox', { name: 'Search everything' }).fill(query);
  await expect(page.getByTestId('universal-search-panel')).toBeVisible();
  await expect(page.getByTestId('usearch-lots')).toBeVisible();
}

/** Visible orange things (the admin orange or the shop orange) inside one part of the screen. */
async function orangeThings(page: Page, selector: string): Promise<number> {
  return page.evaluate((root) => {
    const orange = (c: string) => {
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
      return m !== null && Number(m[1]) > 230 && Number(m[2]) > 80 && Number(m[2]) < 140 && Number(m[3]) < 90;
    };
    let n = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`${root}, ${root} *`))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (orange(style.backgroundColor) || orange(style.color)) n += 1;
    }
    return n;
  }, selector);
}

test('Home: the search box sits under the greeting card and finds all four groups', async ({ page }) => {
  await openAdmin(page, '/admin', 1280);
  // Fix 166 Part C: the greeting (.n66-hi) opens the dashboard's first row
  // and the search box comes directly after it.
  await expect(page.locator('.n66-hi__name')).toBeVisible({ timeout: 20_000 });
  const next = await page.evaluate(() => document.querySelector('[data-testid="dashboard"] .n66-hi')?.nextElementSibling?.querySelector('[data-testid="universal-search"]') instanceof HTMLElement);
  expect(next).toBe(true);
  const first = await page.evaluate(() => document.querySelector('[data-testid="dashboard"] [data-testid="universal-search"]') !== null && document.querySelector('[data-testid="dashboard"]')?.firstElementChild?.contains(document.querySelector('[data-testid="universal-search"]')) === true);
  expect(first).toBe(true);
  // The same search box as the other admin lists.
  await expect(page.getByTestId('universal-search').locator('.adm-search')).toHaveCount(1);

  await openSearch(page);
  const panel = page.getByTestId('universal-search-panel');
  const groups = await panel.locator('.adm-usearch__label').allTextContents();
  expect(groups.map((g) => g.trim())).toEqual(['Products', 'Customers', 'Orders', 'Lots']);
  await expect(page.getByTestId('usearch-products')).toContainText('Test Shampoo 250ml');
  await expect(page.getByTestId('usearch-products')).toContainText('42 in stock');
  await expect(page.getByTestId('usearch-customers')).toContainText('Test Shanto');
  await expect(page.getByTestId('usearch-customers')).toContainText('01711000000 · 6 orders');
  await expect(page.getByTestId('usearch-orders')).toContainText('NM-9001 · Test Shanto');
  await expect(page.getByTestId('usearch-orders')).toContainText('Delivered');
  await expect(page.getByTestId('usearch-lots')).toContainText('Lot L-0999 · Test supplier');
  await expect(page.getByTestId('usearch-lots')).toContainText('60 units · 18 sold from this lot');
  await expect(panel).toContainText('4 results');
  expect(await orangeThings(page, '[data-testid="universal-search-panel"]'), 'no orange in the search panel').toBe(0);
  await page.screenshot({ path: `${SHOTS}/home-search-pc.png` });
});

test('one letter shows no panel; Escape closes the panel', async ({ page }) => {
  await openAdmin(page, '/admin', 1280);
  const input = page.getByTestId('universal-search').getByRole('searchbox', { name: 'Search everything' });
  await expect(input).toBeVisible({ timeout: 20_000 });
  await input.fill('s');
  await page.waitForTimeout(500);
  await expect(page.getByTestId('universal-search-panel')).toHaveCount(0);
  await input.fill('sh');
  await expect(page.getByTestId('universal-search-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('universal-search-panel')).toHaveCount(0);
});

test('tapping a product opens its Edit product page', async ({ page }) => {
  await openAdmin(page, '/admin', 1280);
  await expect.poll(() => productId, { timeout: 20_000 }).not.toBe('');
  await openSearch(page);
  await page.getByTestId('usearch-products').getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/products/${productId}/edit$`));
  await expect(page.getByTestId('product-page')).toBeVisible();
});

test('Edit product: Details and Sales history tabs; Save only on Details', async ({ page }) => {
  if (!productId) {
    await openAdmin(page, '/admin', 1280);
    await expect.poll(() => productId, { timeout: 20_000 }).not.toBe('');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
  for (const width of [1280, 390]) {
    await openAdmin(page, `/admin/products/${productId}/edit`, width);
    await expect(page.getByTestId('product-tab-details')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('product-tab-sales')).toHaveText('Sales history');
    const save = page.getByRole('button', { name: /Save changes|Loading/ }).first();
    await expect(save).toBeVisible();

    await page.getByTestId('product-tab-sales').click();
    const history = page.getByTestId('product-sales-history');
    await expect(history.getByTestId('product-sale-row')).toHaveCount(2);
    await expect(history).toContainText('2 sales · 3 sold');
    await expect(history).toContainText('From lot: L-0999');
    await expect(history).toContainText('Test Shanto');
    await expect(history).toContainText('NM-9001');
    await expect(page.getByRole('button', { name: /Save changes|Loading/ })).toHaveCount(0);
    expect(await orangeThings(page, '[data-testid="product-sales-history"]'), 'no orange in Sales history').toBe(0);
    await page.screenshot({ path: `${SHOTS}/product-sales-${width < 600 ? 'phone' : 'pc'}.png`, fullPage: width < 600 });

    await page.getByTestId('product-tab-details').click();
    await expect(page.getByRole('button', { name: /Save changes|Loading/ }).first()).toBeVisible();
    await expect(page.locator('#product-form')).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('phone 390: the panel fits the screen and the page still scrolls', async ({ page }) => {
  await openAdmin(page, '/admin', 390);
  await openSearch(page);
  const panel = page.getByTestId('universal-search-panel');
  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll at phone width').toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${SHOTS}/home-search-phone.png` });

  // Vertical scroll with the pointer outside the panel (below the search).
  await page.keyboard.press('Escape');
  const canScroll = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 40);
  if (canScroll) {
    await page.mouse.move(195, 700);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  }

  // Dark mode: the same panel, readable.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  // Escape also empties a search box (Chrome), so type the words again.
  await page.getByTestId('universal-search').getByRole('searchbox', { name: 'Search everything' }).fill('sh');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('usearch-lots')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/home-search-dark.png` });
});
