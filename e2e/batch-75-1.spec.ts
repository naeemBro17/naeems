import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, SUPABASE_URL } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { isShopRead } from './helpers/shopReadRules';
import { homeRanges } from '../src/lib/homeDash';

// Batch 75 Part 1: the owner's new Home dashboard. Supabase is over its
// Free egress limit, so every database call the page makes is answered
// here with fixed sample numbers: the admin's own profile, the Home counts,
// customers owing, the Money page's numbers, the year's months, the best
// sellers, the shopping list and the five recent orders. The only reads not
// answered here are the shop-wide ones (product list, options, categories,
// brands, settings): each one is read from Supabase at most once for this
// whole file and then answered from memory. Any other call gets an empty
// answer and is listed, never sent to Supabase. Nothing is saved.

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test admin account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-75-1';
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
const YEAR = Number(TODAY.slice(0, 4));
let admin: TestSession;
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
  console.log(`Batch 75.1 e2e: shop reads from Supabase: ${shopReadsLive} (each once), from memory after that.`);
  if (unexpected.size > 0) console.log(`Batch 75.1 e2e: answered empty (not mocked on purpose):\n  ${[...unexpected].join('\n  ')}`);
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

/* ------------------------------------------------------- sample numbers */

const PROFIT = {
  from: `${TODAY.slice(0, 7)}-01`,
  to: TODAY,
  orders: 12,
  uncosted_orders: 0,
  items_missing_cost: 0,
  sales: 8579,
  cost: 3292,
  provisional: 0,
  delivery: 0,
  courier: 0,
  cost_adjustments: 0,
  locked_adjustments: 0,
  expenses: 1450,
  write_offs: 0,
  owner_use: 0,
  net_profit: 3837,
  profit_share: 1000,
  your_profit: 2837,
  withdrawals: 500,
  left_in_business: 2337,
  owner_money_in: 0,
  not_shop_money: 0,
  count_differences: 0,
};

const POSITION = {
  start_date: '2024-01-01',
  accounts: [
    { account_id: 'acc-bank', name: 'Bank', kind: 'bank', archived: false, balance: 31232 },
    { account_id: 'acc-bkash', name: 'bKash', kind: 'bkash', archived: false, balance: 18950 },
    { account_id: 'acc-cash', name: 'Cash', kind: 'cash', archived: false, balance: 12400 },
    { account_id: 'acc-sf', name: 'With Steadfast', kind: 'steadfast', archived: false, balance: 13000 },
  ],
  accounts_total: 62582,
  with_steadfast: 13000,
  steadfast_reported: null,
  steadfast_reported_at: null,
  unplaced_payouts: [],
  to_receive: 30514,
  previous_balances: 20245,
  previous_corrections: 0,
  customer_advances: 0,
  stock_value: 122350,
  goods_on_open_orders: 0,
  open_orders_value: 0,
  sold_without_stock: 0,
  to_give: 286460,
  to_give_investors: 222260,
  to_give_suppliers: 64200,
  to_give_others: 0,
  to_give_courier: 0,
  to_give_wallets: 0,
  have: 0,
  owe: 0,
  net_worth: 0,
  opening: null,
  since_start: null,
  outside_orders: 0,
  outside_fees: 0,
  outside_unmatched: 0,
  outside: 0,
  expected: 75582,
  difference: 0,
  balanced: true,
  first_wrong: null,
};

const MONEY = {
  summary: {
    profit: PROFIT,
    expenses_by_category: [],
    position: POSITION,
    roi: { average_money: null, begin: null, end: null, percent: null },
    last_payout_account_id: null,
    confirmed: true,
    inventory_mode: true,
    no_buy_price: 0,
    no_weight: 0,
    count_planned: 0,
    count_done: 0,
    count_due: false,
    last_month_locked: true,
    last_month: '2026-11',
  },
  previous: { from: '2026-11-01', to: '2026-11-05', your_profit: 3044, net_profit: 3044 },
  attention: {
    expiring: 0,
    sold_without_stock: 0,
    dues_over_30: 0,
    dues_over_30_amount: 0,
    no_buy_price: 0,
    no_weight: 0,
    count_planned: 0,
    count_done: 0,
    count_due: false,
    last_month_locked: true,
    last_month: '2026-11',
  },
};

function pnlMonth(month: number, sales: number, expenses: number, yourProfit: number) {
  return { ...PROFIT, month: `${YEAR}-${String(month).padStart(2, '0')}-01`, sales, expenses, your_profit: yourProfit, gross_profit: sales / 2, expenses_by_category: [], locked: true };
}

// The months before this one, then this month (the Sales card's ৳8,579).
// Fix 178: this month is always the last one, so the test works in January too.
const EARLIER: [number, number, number][] = [
  [50900, 1510, 14463],
  [30365, 400, 10863],
  [32690, 1736, 9863],
  [30143, 5295, 3558],
  [71000, 18180, 14203],
  [47133, 24801, -3818],
  [39240, 6902, 10277],
  [45655, 9960, 14447],
  [42725, 7853, 12961],
  [46268, 9575, 13597],
  [47423, 11816, 12483],
];
const THIS_MONTH = Number(TODAY.slice(5, 7));
const MONTHS = Array.from({ length: THIS_MONTH }, (_, i) =>
  i + 1 === THIS_MONTH ? pnlMonth(i + 1, 8579, 1450, 2837) : pnlMonth(i + 1, ...EARLIER[i])
);

const PROFIT_LOSS = {
  from: `${YEAR}-01-01`,
  to: TODAY,
  parts: { ...PROFIT, sales: 492121, expenses: 99478, your_profit: 115731, gross_profit: 0 },
  expenses_by_category: [],
  months: MONTHS,
  locked_months: [],
  start_date: '2024-01-01',
};

function sold(id: string, label: string, units: number, sales: number) {
  return { product_id: id, variant_id: null, label, units, stock_unit: 'pcs', pack_size: 1, sales, cost: sales / 2, profit: sales / 2, margin: 50 };
}

const PRODUCTS = {
  from: `${TODAY.slice(0, 7)}-01`,
  to: TODAY,
  totals: { sales: 8579, cost: 3292, profit: 5287, orders: 12, uncosted_orders: 0 },
  sold: [
    sold('00000000-0000-4000-8000-0000000b0001', 'Test Sunscreen SPF50 100ml', 6, 3540),
    sold('00000000-0000-4000-8000-0000000b0002', 'Test Shampoo 250ml', 4, 1960),
    sold('00000000-0000-4000-8000-0000000b0003', 'Test Body Wash 500ml', 3, 1500),
    sold('00000000-0000-4000-8000-0000000b0004', 'Test Lip Balm', 2, 579),
    sold('00000000-0000-4000-8000-0000000b0005', 'Test Night Cream 50g', 1, 1000),
  ],
  units: [
    { product_id: '00000000-0000-4000-8000-0000000b0001', variant_id: null, label: 'Test Sunscreen SPF50 100ml', is_active: true, stock_unit: 'pcs', pack_size: 1, units_left: 14, stock_value: 0, sold_60: 0, last_sold: null, has_cost: true },
  ],
  locked_months: [],
};

function order(n: number, name: string, total: number, status: string, hoursAgo: number, quantities: number[]) {
  return {
    id: `00000000-0000-4000-8000-00000000c00${n}`,
    order_number: `NM-90${n}0`,
    customer_name: name,
    total,
    status,
    created_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
    order_items: quantities.map((quantity) => ({ quantity })),
  };
}

const ORDERS = [
  order(5, 'Tasnia Rahman', 2340, 'pending', 1, [1, 2]),
  order(4, 'Farhan Ahmed', 1180, 'confirmed', 5, [1]),
  order(3, 'Nusrat Jahan', 3560, 'shipped', 26, [2, 1, 1]),
  order(2, 'Rafiq Islam', 890, 'delivered', 50, [1]),
  order(1, 'Mim Akter', 1499, 'cancelled', 80, [1]),
];

/** Every answer the owner's Home needs; the money_dashboard calls are kept. */
async function mockHome(page: Page): Promise<Record<string, unknown>[]> {
  await answerEverythingElse(page);
  await mockTable(page, 'profiles', [
    { id: admin.userId, role: 'admin', status: 'approved', full_name: 'Test Admin', phone: null, created_at: '2026-01-01T00:00:00Z' },
  ]);
  await mockTable(page, 'staff_members', []);
  await mockRpc(page, 'staff_my_role', null);
  await mockRpc(page, 'admin_dashboard', {
    can_see_sales: true,
    low_stock_threshold: 5,
    today_orders: 2,
    today_total: 3520,
    to_confirm: 0,
    on_the_way: 1,
    month_orders: 12,
    month_total: 8579,
    low_stock: 0,
    reviews_pending: 0,
    wholesalers_pending: 0,
  });
  await mockRpc(page, 'admin_customers_v3', [
    { customer_key: 'ph:01700000001', profile_id: null, full_name: 'Sample Owing One', email: '', phone: '01700000001', order_count: 4, total_spent: 40000, total_due: 30514, hidden: false },
    { customer_key: 'ph:01700000002', profile_id: null, full_name: 'Sample Owing Two', email: '', phone: '01700000002', order_count: 2, total_spent: 25000, total_due: 20245, hidden: false },
  ]);
  await mockRpc(page, 'steadfast_unpaid_orders', []);
  await mockRpc(page, 'store_wallet_waiting', []);
  await mockRpc(page, 'admin_shopping_list', [
    { product_id: '00000000-0000-4000-8000-0000000b0001', variant_id: null, product_name: 'Test Sunscreen SPF50 100ml', option_label: null, qty: 2, unit: 'pcs', orders: [] },
    { product_id: '00000000-0000-4000-8000-0000000b0002', variant_id: null, product_name: 'Test Shampoo 250ml', option_label: null, qty: 1, unit: 'pcs', orders: [] },
    { product_id: '00000000-0000-4000-8000-0000000b0003', variant_id: null, product_name: 'Test Body Wash 500ml', option_label: null, qty: 3, unit: 'pcs', orders: [] },
  ]);
  const moneyCalls = await mockRpc(page, 'money_dashboard', MONEY);
  await mockRpc(page, 'report_profit_loss', PROFIT_LOSS);
  await mockRpc(page, 'report_products', PRODUCTS);
  await page.route(/\/rest\/v1\/orders(\?|$)/, async (route: Route) => {
    if (route.request().method() === 'GET') await route.fulfill(json(ORDERS));
    else await route.fulfill(json([]));
  });
  return moneyCalls;
}

async function openHome(
  page: Page,
  width: number,
  theme: 'light' | 'dark' = 'light',
  moreMocks?: (page: Page) => Promise<void>,
): Promise<Record<string, unknown>[]> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  const calls = await mockHome(page);
  // Registered after mockHome, so these win over its catch-all answer.
  if (moreMocks) await moreMocks(page);
  await useSessionInPage(page, admin);
  await page.goto('/admin');
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  await expect(page.getByTestId('dashboard')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('dash-sales-value')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('home-best-row')).toHaveCount(5);
  await expect(page.getByTestId('home-order-row')).toHaveCount(5);
  await expect(page.getByTestId('home-year-sum')).toBeVisible();
  return calls;
}

/** Elements whose own background is the brand orange (admin or shop). */
async function orangeBackgrounds(page: Page): Promise<number> {
  return page.evaluate(() => {
    let n = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="dashboard"], [data-testid="dashboard"] *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const bg = getComputedStyle(el).backgroundColor;
      if (bg === 'rgb(242, 89, 42)' || bg === 'rgb(255, 122, 69)') n += 1;
    }
    return n;
  });
}

test('owner dashboard on a computer: the Money page numbers, one orange button', async ({ page }) => {
  await openHome(page, 1440);
  // Fix 166: the big hero card is replaced by the greeting row.
  await expect(page.getByTestId('dashboard')).toContainText('Good ');
  expect(await orangeBackgrounds(page), 'New order is the one orange element').toBe(1);
  await expect(page.getByTestId('home-new-order')).toHaveCSS('background-color', /rgb\((242, 89, 42|255, 122, 69)\)/);

  await expect(page.getByTestId('dash-sales-value')).toHaveText('৳8,579');
  await expect(page.getByTestId('dash-sales')).toContainText('12 orders');
  await expect(page.getByTestId('dash-expenses-value')).toHaveText('৳1,450');
  await expect(page.getByTestId('dash-expense-ratio')).toHaveText('16.9% of sales');
  await expect(page.getByTestId('dash-expenses')).toContainText('৳17 of every ৳100');
  await expect(page.getByTestId('dash-your-profit')).toHaveText('৳2,837');
  await expect(page.getByTestId('dash-profit-note')).toContainText('after ৳1,000 profit share');
  await expect(page.getByTestId('dash-change')).toHaveClass(/hd-pill--down/);
  await expect(page.getByTestId('dash-money-now-value')).toHaveText('৳75,582');
  await expect(page.getByTestId('dash-money-now').getByTestId('dash-balance-ok')).toHaveText('All figures match');

  await expect(page.getByTestId('kpi-confirm-count')).toHaveText('0');
  await expect(page.getByTestId('kpi-way-count')).toHaveText('1');
  await expect(page.getByTestId('home-shopping')).toContainText('3');
  await expect(page.getByTestId('home-due-tile')).toContainText('৳50,759');
  await expect(page.getByTestId('home-suppliers-tile')).toContainText('৳64,200');
  // Batch 77: the tile opens the Suppliers tab.
  await expect(page.getByTestId('home-suppliers-tile')).toHaveAttribute('href', /tab=suppliers$/);

  await expect(page.getByTestId('home-year-chart')).toBeVisible();
  await expect(page.getByTestId('home-year-pick')).toContainText('Sales ৳8,579');
  await expect(page.getByTestId('home-year-sales')).toHaveText('৳4,92,121');
  await expect(page.getByTestId('home-best-sellers')).toContainText('Test Sunscreen SPF50 100ml');
  await expect(page.getByTestId('home-best-row').first()).toContainText('6 sold');
  await expect(page.getByTestId('home-best-row').first()).toContainText('14 in stock');
  await expect(page.getByTestId('home-recent-orders')).toContainText('Tasnia Rahman');
  await expect(page.getByTestId('home-order-row').first()).toHaveAttribute('href', '/admin/orders/NM-9050');
  await expect(page.getByTestId('home-order-row').first()).toContainText('3 items');

  const money = page.getByTestId('dash-money');
  await expect(money.getByTestId('dash-steadfast')).toContainText('৳13,000');
  await expect(money.getByTestId('dash-receive')).toHaveText('৳50,759');
  await expect(money.getByTestId('dash-give')).toHaveText('৳64,200');
  await expect(money.getByTestId('dash-stock')).toHaveText('৳1,22,350');
  await expect(money.getByTestId('dash-investors')).toHaveText('৳2,22,260');
  await expect(money.getByTestId('dash-took')).toHaveText('৳500');
  await expect(money.getByTestId('dash-left')).toHaveText('৳2,337');

  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/dashboard-pc.png`, fullPage: true });
});

test('Week / Month / Year and the arrows ask for the right dates', async ({ page }) => {
  const calls = await openHome(page, 1440);
  const now = homeRanges('month', 0, TODAY);
  await expect(page.getByTestId('home-period-label')).toHaveText(now.label);
  await expect(page.getByTestId('home-period-next')).toBeDisabled();
  await expect(page.getByTestId('home-period-now')).toHaveCount(0);

  await page.getByTestId('home-period-back').click();
  const last = homeRanges('month', -1, TODAY);
  await expect(page.getByTestId('home-period-label')).toHaveText(last.label);
  await expect.poll(() => calls.at(-1)?.p_from).toBe(last.current.from);
  expect(calls.at(-1)).toMatchObject({ p_from: last.current.from, p_to: last.current.to, p_prev_from: last.previous.from, p_prev_to: last.previous.to });
  await expect(page.getByTestId('home-period-now')).toBeVisible();
  await expect(page.getByText(last.compareText)).toBeVisible();

  await page.getByTestId('home-period-now').click();
  await expect(page.getByTestId('home-period-label')).toHaveText(now.label);
  await expect(page.getByTestId('home-period-now')).toHaveCount(0);

  await page.getByTestId('home-period-year').click();
  await expect(page.getByTestId('home-period-label')).toHaveText(String(YEAR));
  await expect(page.getByTestId('home-period-year')).toHaveAttribute('aria-pressed', 'true');
  const year = homeRanges('year', 0, TODAY);
  await expect.poll(() => calls.at(-1)?.p_from).toBe(year.current.from);
  expect(calls.at(-1)).toMatchObject({ p_to: year.current.to });
});

test('Batch 75.2: best seller photos, "I must pay" tile, no "Updating…", a plain message for months before the books', async ({ page }) => {
  // The photo read is answered here and never reaches Supabase. The picture
  // itself is a Storage file: e2e/fixtures.ts answers it with a placeholder.
  const thumb = `${SUPABASE_URL}/storage/v1/object/public/product-images/e2e-thumb-75-2.webp`;
  await openHome(page, 390, 'light', (p) =>
    p.route(/\/rest\/v1\/products\?/, async (route: Route) => {
      if (route.request().url().includes('image_urls_thumb')) {
        await route.fulfill(json([{ id: '00000000-0000-4000-8000-0000000b0001', image_urls_thumb: [thumb] }, { id: '00000000-0000-4000-8000-0000000b0002', image_urls_thumb: null }]));
        return;
      }
      await route.fallback();
    }),
  );
  await expect(page.getByTestId('home-best-row').first().locator('img.hd-best__img')).toHaveAttribute('src', thumb);
  await expect(page.getByTestId('home-best-row').nth(1).locator('img')).toHaveCount(0);

  // to_give_investors 2,22,260 + to_give_suppliers 64,200.
  const mustPay = page.getByTestId('home-must-pay-tile');
  await expect(mustPay).toContainText('৳2,86,460');
  await expect(mustPay).toContainText('I must pay');
  await expect(mustPay.locator('b')).toHaveClass(/n66-red/);
  await expect(mustPay).toHaveAttribute('href', /tab=money&m=people$/);
  await expect(page.getByTestId('home-money-updating')).toHaveCount(0);

  await page.route(/\/rest\/v1\/rpc\/money_dashboard(\?|$)/, (route: Route) =>
    route.fulfill(json({ code: 'P0001', message: 'Pick a date range.', details: null, hint: null }, 400)),
  );
  await page.getByTestId('home-period-back').click();
  const last = homeRanges('month', -1, TODAY);
  await expect(page.getByTestId('dash-error')).toHaveText(`Sales figures are not available before ${last.label}. Try a more recent month.`);
  await expect(page.getByTestId('dash-error')).toHaveAttribute('role', 'alert');
  await expect(page.getByTestId('home-must-pay-tile')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/batch-75-2-phone.png`, fullPage: true });
});

// Fix 94: 1024 to 1920 px, and the amount itself (it was cut inside its text box).
for (const width of [1024, 1280, 1440, 1920]) {
  test(`Batch 75.2: at ${width} px every Today's work amount stays inside its own tile`, async ({ page }) => {
    await openHome(page, width);
    await expect(page.getByTestId('home-must-pay-tile')).toBeVisible();
    if (width === 1440) await page.locator('.n66-tw').screenshot({ path: 'reports/fix-94-screens/home-todays-work-1440.png' });
    // Fix 94: Naeem's PC showed "৳59,9(" (a wider font / zoom than the
    // test's): the amounts are made wider here so the same squeeze shows.
    await page.addStyleTag({ content: '.n66-tw__tile b { letter-spacing: 4px; }' });
    const spill = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>('.n66-tw__tile'))
        .filter((tile) => {
          // Fix 166: tiles are plain text in one row (no box of their own):
          // the amount must stay inside its tile and never be cut.
          const box = tile.getBoundingClientRect();
          const value = tile.querySelector('b') as HTMLElement;
          const amount = value.getBoundingClientRect();
          return tile.scrollWidth > tile.clientWidth || amount.right > box.right + 0.5 || value.scrollWidth > value.clientWidth + 0.5;
        })
        .map((tile) => tile.textContent ?? ''),
    );
    expect(spill, 'tiles whose text runs past their edge').toEqual([]);
    await page.locator('.n66-tw').screenshot({ path: `${SHOTS}/batch-75-2-today-${width}.png` });
  });
}

test('Add entry menu: Expense, Profit share, Move money, Supplier payment; Escape closes it', async ({ page }) => {
  await openHome(page, 1440);
  await expect(page.getByTestId('home-new-order')).toHaveAttribute('href', '/admin/orders/new');
  await page.getByTestId('home-add-entry').click();
  const menu = page.getByTestId('home-add-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText([/Expense/, /Profit share/, /Move money/, /Supplier payment/]);
  // Fix 155: Expense opens the Expenses page.
  await expect(page.getByTestId('home-add-expense')).toHaveAttribute('href', /tab=money&m=expenses$/);
  await expect(page.getByTestId('home-add-share')).toHaveAttribute('href', /tab=money&m=add&id=investor_profit_share$/);
  await expect(page.getByTestId('home-add-move')).toHaveAttribute('href', /tab=money&m=add&id=transfer$/);
  await expect(page.getByTestId('home-add-supplier')).toHaveAttribute('href', /tab=suppliers&s=pay$/);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('home-add-entry')).toBeFocused();
});

test('phone 390: no sideways scroll, and the page scrolls with a finger on the chart', async ({ page }) => {
  await openHome(page, 390);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(overflow, 'no sideways scroll at phone width').toBeLessThanOrEqual(390);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/dashboard-phone.png`, fullPage: true });

  const svg = page.locator('.hd-chart__svg');
  await expect(svg).toHaveCSS('touch-action', 'pan-y');
  await svg.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -120));
  const box = await svg.boundingBox();
  expect(box).not.toBeNull();
  const start = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
  const before = await page.evaluate(() => window.scrollY);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y - i * 20 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before + 40);
});

test('computer, dark mode', async ({ page }) => {
  await openHome(page, 1440, 'dark');
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/dashboard-pc-dark.png`, fullPage: true });
});

// Fix 94: "Processing" (and every step) has ONE colour everywhere: the Home
// list's dot uses the shared status colours (orderStatusStyle.tsx), like
// the Orders list, on phone and computer, light and dark.
const SHARED_FG: Record<string, { light: string; dark: string }> = {
  processing: { light: 'rgb(180, 83, 9)', dark: 'rgb(251, 191, 36)' },
  confirmed: { light: 'rgb(29, 78, 216)', dark: 'rgb(96, 165, 250)' },
  in_transit: { light: 'rgb(219, 39, 119)', dark: 'rgb(244, 114, 182)' },
  delivered: { light: 'rgb(21, 128, 61)', dark: 'rgb(74, 222, 128)' },
};
for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`Fix 94: Home recent orders use the shared status colour at ${width} px (${theme})`, async ({ page }) => {
      await openHome(page, width, theme);
      const dots = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[data-testid="home-order-row"] i.st-dot')).map((i) => ({
          step: i.dataset.status ?? '',
          bg: getComputedStyle(i).backgroundColor,
        })),
      );
      expect(dots.length).toBeGreaterThanOrEqual(4);
      for (const d of dots) expect(d.bg, d.step).toBe(SHARED_FG[d.step][theme]);
    });
  }
}
