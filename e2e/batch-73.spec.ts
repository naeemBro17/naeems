import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Batch 73: profit by ORDER DATE, and Reports → Monthly profit.
//
// The database part (e2e/sql/batch-73.sql) is one transaction that is always
// rolled back, with made-up products, orders, a Kaarbar bill, expenses and
// write-offs only. Inventory mode is changed only inside that transaction;
// the live shop is never touched. A snapshot of money_position() is taken
// first in the same transaction, to prove the Money check is unchanged.
// Fix 84: against today's live functions (migration-069 is on the live
// database; replaying it put back older copies of functions later batches
// rewrote, and the Money check read ৳20,245 off), in one snapshot
// (REPEATABLE READ) so a real order arriving mid-run can't change it.
// The screens run against the live shop with profit_month / order_profit
// answered in this test browser, and any other write is blocked: nothing is
// saved to Supabase. No real Storage file is downloaded (./fixtures).

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-73-screens';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/* ------------------------------------------------------------- database */

test('database: profit by order date, Monthly profit, Money check unchanged (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // money_position() as the admin, before the test's own steps (same transaction).
  const before = `SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM auth.users WHERE lower(email) = lower('${E2E_ADMIN_EMAIL}')), 'role', 'authenticated', 'aal', 'aal2')::text, true);
CREATE TEMP TABLE _b73_pos_before ON COMMIT DROP AS SELECT money_position() AS pos;`;
  const script = readFileSync('e2e/sql/batch-73.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN ISOLATION LEVEL REPEATABLE READ;\n${before}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});

/* ---------------------------------------------------------------- helpers */

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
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

async function phone(page: Page): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  await useSessionInPage(page, admin);
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, scheme);
    await page.waitForTimeout(300);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/${name}-375-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
}

function dhakaMonth(): string {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 7);
}

function monthName(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

const MONTH_DATA = {
  from: '',
  to: '',
  all_time: false,
  orders: 35,
  cancelled_returned: 1,
  sales: 99844,
  expenses: 79337,
  profit: 20507,
  due: 20685,
  due_orders: 9,
  waiting_courier: 2,
  estimated: true,
  missing_price_products: 1,
  sales_lines: [
    { key: 'products', label: 'Products sold', hint: '35 orders', amount: 97423 },
    { key: 'delivery', label: 'Delivery charge collected', hint: null, amount: 2421 },
  ],
  expense_lines: [
    { key: 'product_cost', label: 'Product cost', hint: 'Buying price of items sold', amount: 65300 },
    { key: 'cat:a', label: 'Salaries & bonus', hint: null, amount: 4000 },
    { key: 'cat:b', label: 'Subscriptions (Ai / Services)', hint: null, amount: 2781 },
    { key: 'courier', label: 'Courier charges', hint: 'Steadfast, incl. returns', amount: 2221 },
    { key: 'damaged', label: 'Damaged / written off', hint: null, amount: 635 },
    { key: 'own_use', label: 'Taken for myself', hint: null, amount: 300 },
    { key: 'cost_fix', label: 'Cost corrections', hint: null, amount: 100 },
  ],
};

const ALL_DATA = {
  ...MONTH_DATA,
  all_time: true,
  orders: 364,
  sales: 1176442,
  expenses: 954030,
  profit: 222412,
  due: 53828,
  due_orders: 14,
  waiting_courier: 6,
  missing_price_products: 3,
  sales_lines: [
    { key: 'products', label: 'Products sold', hint: '364 orders', amount: 1167952 },
    { key: 'delivery', label: 'Delivery charge collected', hint: null, amount: 8490 },
  ],
};

/** profit_month answered here: All time when p_from is null. */
async function monthProfitAnswered(page: Page): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  await page.route(/\/rest\/v1\/rpc\/profit_month/, async (route) => {
    const args = route.request().postDataJSON() as { p_from: string | null; p_to: string | null };
    calls.push(args);
    await json(route, args.p_from === null ? { ...ALL_DATA, from: '2025-08-10', to: '2026-12-03' } : { ...MONTH_DATA, from: args.p_from, to: args.p_to });
  });
  return calls;
}

/* ---------------------------------------------------------------- screens */

test('Monthly profit: month, All time and back, expense breakdown and Back, at 375 px', async ({ page }) => {
  test.setTimeout(120_000);
  const blocked = await noWrites(page);
  const calls = await monthProfitAnswered(page);
  await phone(page);
  const month = dhakaMonth();

  await page.goto('/admin?tab=reports');
  const rows = page.locator('[data-testid^="report-row-"]');
  await expect(rows.first()).toHaveText('Monthly profit');
  await rows.first().click();
  await expect(page).toHaveURL(/r=profit/);
  await expect(page.getByTestId('pf-month-name')).toHaveText(monthName(month));
  await expect(page.getByTestId('pf-profit')).toContainText('20,507');
  await expect(page.getByText('2 orders still waiting for Steadfast\'s final numbers')).toBeVisible();
  await expect(page.getByTestId('pf-missing')).toContainText('1 product has no buying price');
  await expect(page.getByRole('button', { name: 'Next month' })).toBeDisabled();
  expect(calls.at(-1)).toEqual({ p_from: `${month}-01`, p_to: expect.stringMatching(new RegExp(`^${month}-(28|29|30|31)$`)) });
  await shoot(page, '01-monthly-profit-month');

  // All time, then back to the month.
  await page.getByRole('tab', { name: 'All time' }).click();
  await expect(page).toHaveURL(/pm=all/);
  await expect(page.getByTestId('pf-month-name')).toHaveText('All time');
  await expect(page.getByTestId('pf-due')).toContainText('Everything still owed today');
  expect(calls.at(-1)).toEqual({ p_from: null, p_to: null });
  await shoot(page, '02-monthly-profit-all-time');
  await page.getByRole('tab', { name: 'Month' }).click();
  await expect(page.getByTestId('pf-month-name')).toHaveText(monthName(month));

  // Previous month.
  await page.getByRole('button', { name: 'Previous month' }).click();
  const prev = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
  await expect(page.getByTestId('pf-month-name')).toHaveText(monthName(prev));
  await expect(page.getByRole('button', { name: 'Next month' })).toBeEnabled();

  // Expense breakdown, then Back.
  await page.getByTestId('pf-expenses').click();
  await expect(page).toHaveURL(/pv=expenses/);
  await expect(page.getByRole('heading', { name: `Expenses · ${monthName(prev)}` })).toBeVisible();
  await expect(page.getByTestId('pf-line-product_cost')).toContainText('Buying price of items sold');
  await expect(page.getByText('Total expenses')).toBeVisible();
  await expect(page.getByText('Sales, for comparison')).toBeVisible();
  await shoot(page, '03-expense-breakdown');
  await page.getByRole('button', { name: /back/i }).first().click();
  await expect(page).not.toHaveURL(/pv=expenses/);
  await expect(page.getByTestId('pf-month-name')).toHaveText(monthName(prev));
  await expect(page.getByTestId('pf-hero')).toBeVisible();

  // Set prices opens Inventory → Set buying prices.
  await page.getByTestId('pf-missing').getByText('Set prices').click();
  await expect(page).toHaveURL(/tab=inventory&inv=prices/);
  expect(blocked).toEqual([]);
});

test('Monthly profit before the Batch 73 SQL: a calm "Run the Batch 73 SQL"', async ({ page }) => {
  const blocked = await noWrites(page);
  await page.route(/\/rest\/v1\/rpc\/profit_month/, (route) =>
    json(route, { code: 'PGRST202', message: 'Could not find the function public.profit_month' }, 404)
  );
  await phone(page);
  await page.goto(`/admin?tab=reports&r=profit&pm=${dhakaMonth()}`);
  await expect(page.getByText('Run the Batch 73 SQL')).toBeVisible();
  await noSideScroll(page);
  expect(blocked).toEqual([]);
});

test('Home: This month opens Monthly profit for the current month', async ({ page }) => {
  const blocked = await noWrites(page);
  await phone(page);
  await page.goto('/admin');
  // Batch 75 Part 1: Week / Month / Year (Month first); a year opens Profit
  // & loss on that year's own dates.
  await page.getByTestId('home-period-month').click();
  await expect(page.getByTestId('dash-profit')).toHaveAttribute('href', `/admin?tab=reports&r=profit&pm=${dhakaMonth()}`);
  await page.getByTestId('home-period-year').click();
  await expect(page.getByTestId('dash-profit')).toHaveAttribute('href', new RegExp(`r=pnl&rp=custom&rf=${dhakaMonth().slice(0, 4)}-01-01`));
  expect(blocked).toEqual([]);
});

test('Order page: Profit card with Estimated, counted month and No buying price yet', async ({ page }) => {
  test.setTimeout(120_000);
  const orders = await select<{ id: string; order_number: string; created_at: string }[]>(
    admin.accessToken,
    'orders?select=id,order_number,created_at&order=created_at.desc&limit=1'
  );
  const order = orders.data?.[0];
  test.skip(!order, 'No order to open.');
  if (!order) return;
  const items = await select<{ id: string }[]>(admin.accessToken, `order_items?select=id&order_id=eq.${order.id}&limit=1`);
  const itemId = items.data?.[0]?.id ?? '';

  const blocked = await noWrites(page);
  const counted = new Date(new Date(order.created_at).getTime() + 6 * 3600 * 1000).toISOString().slice(0, 7);
  await page.route(/\/rest\/v1\/rpc\/order_profit/, (route) =>
    json(route, {
      status: 'shipped',
      costed: false,
      items_missing_cost: 1,
      sale: 1799,
      cost: 0,
      provisional: 0,
      delivery: 70,
      return_delivery_paid: 0,
      courier: 68,
      courier_known: false,
      courier_kind: 'unknown',
      courier_charge: 0,
      cod_fee: 0,
      bill_paid_separately: 0,
      profit: 1801,
      margin: 100.1,
      counted_at: null,
      filled_adjustments: 0,
      counted_month: counted,
      courier_final: false,
      courier_estimate: true,
      created_at: order.created_at,
      delivered_at: null,
      missing_item_ids: [itemId],
    })
  );
  await phone(page);
  await page.goto(`/admin/orders/${encodeURIComponent(order.order_number)}`);
  // Fix 167: Profit opens on a tap.
  await page.getByTestId('order-profit-toggle').click({ timeout: 30_000 });
  const card = page.getByTestId('order-profit');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('order-profit-estimated')).toHaveText('Estimated');
  await expect(card.getByTestId('order-profit-month')).toContainText('Counted in');
  await expect(card.getByTestId('order-profit-not-final')).toHaveText(
    'Not final: 1 item has no buying price, Steadfast has not sent final numbers'
  );
  await expect(card.getByTestId('order-profit-add-price')).toHaveText('Add buying price');
  await expect(card.getByTestId('order-profit-courier-tag')).toHaveText('Expected');
  await expect(page.getByTestId('order-item-no-price').first()).toHaveText('No buying price yet');
  await page.getByTestId('order-item-no-price').first().scrollIntoViewIfNeeded();
  await shoot(page, '04-order-items-no-price');
  await card.scrollIntoViewIfNeeded();
  await shoot(page, '05-order-profit-estimated');
  expect(blocked).toEqual([]);
});
