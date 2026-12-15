import { readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 94: the due reminder's link (/balance/<secret>) lists EVERY unpaid
// website order of that one customer, never a fully paid one, never another
// customer's, and never an old Kaarbar order (those and the previous balance
// are one "earlier balance" number). The database rules run in
// e2e/sql/fix-94.sql (one transaction, always rolled back, made-up customers
// only). The page's wording and sums are checked by src/lib/fix94.test.ts.

test('Balance link: all unpaid orders of this customer only, no Kaarbar items (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-088-fix94-customer-balance-link.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-94.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(18);
});

// ---------------------------------------------------------------- the page
// The page's answer is made up here (customer_balance is answered by the
// test), so no real customer's dues are read.

const SECRET = 'f94page'.padEnd(64, '0');

async function answerBalance(page: Page, body: unknown | (() => unknown)): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/customer_balance(\?|$)/, async (route: Route) => {
    const answer = typeof body === 'function' ? (body as () => unknown)() : body;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(answer) });
  });
}

async function openBalance(page: Page, theme: 'light' | 'dark', width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
  await page.goto(`/balance/${SECRET}`);
}

const TWO_ORDERS = {
  total: 1890,
  earlier: 450,
  orders: [
    { order_number: 'NM-9402', created_at: '2026-12-14T10:00:00Z', total: 570, paid: 200, due: 370 },
    { order_number: 'NM-9401', created_at: '2026-12-12T10:00:00Z', total: 1070, paid: 0, due: 1070 },
  ],
};

for (const theme of ['light', 'dark'] as const) {
  test(`Balance page at 360 px (${theme}): every unpaid order, one earlier balance line, how to pay`, async ({ page }) => {
    test.setTimeout(60_000);
    await answerBalance(page, TWO_ORDERS);
    await openBalance(page, theme, 360);
    await expect(page.getByTestId('balance-total')).toHaveText('৳1,890 still due', { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Your balance' })).toBeVisible();
    await expect(page.getByText('Orders with an amount due')).toBeVisible();
    const rows = page.getByTestId('balance-order');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('NM-9402 · 14 Dec 2026');
    await expect(rows.nth(0)).toContainText('Total ৳570 · Paid ৳200 · Due ৳370');
    await expect(rows.nth(1)).toContainText('NM-9401 · 12 Dec 2026');
    await expect(page.getByTestId('balance-earlier')).toHaveText(/Earlier balance\s*৳450/);
    await expect(page.getByText('How to pay', { exact: true })).toBeVisible();
    await expect(page.getByTestId('balance-how-to-pay')).toHaveText(/^Send by bKash or Nagad to 01\d{9}, then message us so we can confirm\.$/);
    const wa = page.getByTestId('balance-whatsapp');
    await expect(wa).toHaveText('Message us on WhatsApp');
    const href = (await wa.getAttribute('data-href')) ?? '';
    expect(decodeURIComponent(href.split('text=')[1] ?? '')).toBe('Hi, I have paid ৳ for my balance.');
    // Nothing runs off the side at phone width.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `reports/fix-94-screens/balance-360-${theme}.png`, fullPage: true });
  });
}

test('Balance page: nothing due shows the friendly paid-up message; a wrong link says so', async ({ page }) => {
  test.setTimeout(60_000);
  let answer: unknown = { total: 0, earlier: 0, orders: [] };
  await answerBalance(page, () => answer);
  await openBalance(page, 'light', 360);
  await expect(page.getByTestId('balance-paid-up')).toContainText("You're all paid up. Thank you!", { timeout: 20_000 });
  await expect(page.getByTestId('balance-order')).toHaveCount(0);
  await page.screenshot({ path: 'reports/fix-94-screens/balance-360-paid-up.png' });
  answer = null;
  await page.reload();
  await expect(page.getByTestId('balance-invalid')).toContainText('This link is not valid any more.', { timeout: 20_000 });
});

// ---------------------------------------------------------------- admin Orders on a phone
// The orders list is answered empty here (no live orders are read); only
// the three filter menus are checked.

test('Admin Orders at 360 px: the three filter menus show every choice in full; no "This month" box', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  const admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.route(/\/rest\/v1\/(orders|order_payments)\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[]' });
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=orders');
  const menus = page.locator('.adm-orders .adm-filter-row > select');
  await expect(menus).toHaveCount(3, { timeout: 20_000 });
  // Every choice of every menu, picked in turn, fits inside its box.
  const cut = await page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    const out: string[] = [];
    for (const select of Array.from(document.querySelectorAll<HTMLSelectElement>('.adm-orders .adm-filter-row > select'))) {
      const style = getComputedStyle(select);
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      for (const option of Array.from(select.options)) {
        const label = option.text.replace(/\(0\)/, '(999)');
        if (canvas.measureText(label).width > room) out.push(`${label} (${Math.round(room)} px)`);
      }
    }
    return out;
  });
  expect(cut, 'menu choices that do not fit').toEqual([]);
  await expect(page.locator('.order-monthly-summary')).toHaveCount(0);
  await page.screenshot({ path: 'reports/fix-94-screens/orders-filters-360.png' });
});

// Part 2.4: "Processing" is one colour (the shared Fix 76.2 amber) in the
// Orders list on a phone (text pill) and on a computer (icon pill), light
// and dark. One made-up order; no live orders are read.
const PROCESSING = { light: { bg: 'rgb(254, 243, 199)', fg: 'rgb(180, 83, 9)' }, dark: { bg: 'rgb(58, 42, 10)', fg: 'rgb(251, 191, 36)' } };
const FAKE_ORDER = {
  id: '00000000-0000-4000-8000-000000009401', order_number: 'NM-9401', customer_id: null, customer_name: 'F94 Made Up', customer_phone: '01799999401',
  division: 'Dhaka', district: 'Dhaka', thana: 'Gulshan', address_line: 'F94 road', delivery_zone: 'inside_dhaka', delivery_fee: 70, subtotal: 1000,
  discount: 0, promo_code: null, total: 1070, payment_method: 'cod', bkash_trx_id: null, bkash_sender: null, payment_status: 'unpaid',
  status: 'pending', tracking_number: null, customer_note: null, admin_note: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  steadfast_consignment_id: null, steadfast_tracking_code: null, steadfast_status: null, steadfast_tracking_link: null, source: 'facebook',
  collect_mode: 'cod', list_value: 0, free_value: 0, order_items: [],
};
for (const width of [360, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`Admin Orders at ${width} px (${theme}): "Processing" uses the one shared colour`, async ({ page }) => {
      test.setTimeout(90_000);
      test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
      const admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
      await page.route(/\/rest\/v1\/(orders|order_payments)\?/, async (route: Route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const body = /\/rest\/v1\/orders\?/.test(route.request().url()) ? [FAKE_ORDER] : [];
        await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
      });
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await useSessionInPage(page, admin);
      await page.goto('/admin?tab=orders');
      const pill = page.getByTestId('order-status-pill').first();
      await expect(pill).toHaveText('Processing', { timeout: 20_000 });
      await expect(pill).toHaveCSS('background-color', PROCESSING[theme].bg);
      await expect(pill).toHaveCSS('color', PROCESSING[theme].fg);
    });
  }
}
