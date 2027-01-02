import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Batch 74: old Kaarbar bills are orders (source 'kaarbar').
//
// The live shop has no Kaarbar orders until Naeem runs migration-070, and
// this batch writes nothing to Supabase. So the old orders here are
// MADE UP and answered in the browser: the Orders list's Kaarbar read, one
// Kaarbar order's page and a customer's old orders. Everything else is read
// as usual. The database side (conversion, guards, profit, Money check,
// dues) was tested in a rolled-back transaction (reports/batch-74.txt).

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test admin in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-74-screens';
const ORDER_ID = 'b7400000-0000-4000-8000-000000000945';
const ORDER2_ID = 'b7400000-0000-4000-8000-000000000946';
const TAMANNA = 'p:bbb552d7-1e45-4ee1-8e11-684a331e7540';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function oldOrder(id: string, number: string, day: string, total: number): Record<string, unknown> {
  return {
    id,
    order_number: number,
    customer_id: null,
    source: 'kaarbar',
    customer_name: 'Test Older Customer',
    customer_phone: '01700000074',
    division: '',
    district: '',
    thana: '',
    address_line: '',
    delivery_zone: 'hand_delivered',
    delivery_fee: 0,
    subtotal: total,
    discount: 0,
    discount_reason: null,
    discount_note: null,
    list_value: total,
    free_value: 0,
    promo_code: null,
    total,
    payment_method: 'cash',
    bkash_trx_id: null,
    bkash_sender: null,
    payment_status: total > 3000 ? 'unpaid' : 'paid',
    status: 'delivered',
    tracking_number: null,
    customer_note: null,
    admin_note: null,
    steadfast_consignment_id: null,
    steadfast_tracking_code: null,
    steadfast_tracking_link: null,
    steadfast_status: null,
    steadfast_status_updated_at: null,
    alt_phone: null,
    courier_note: null,
    admin_customer_id: null,
    steadfast_cod_amount: null,
    steadfast_outdated: [],
    collect_mode: 'pay_later',
    advance_discount: 0,
    advance_discount_type: null,
    advance_discount_value: null,
    note_to_customer: null,
    note_to_customer_at: null,
    note_to_customer_seen_at: null,
    return_delivery_paid: 0,
    created_at: `${day}T06:00:00+00:00`,
    updated_at: `${day}T06:00:00+00:00`,
  };
}

const ORDERS = [oldOrder(ORDER_ID, 'SS0945', '2025-08-20', 4030), oldOrder(ORDER2_ID, 'SS0946', '2025-08-12', 1200)];
const PAYMENTS = [
  {
    id: 'b7400000-0000-4000-8000-0000000000a1', order_id: ORDER_ID, kind: 'payment', amount: 3000, method: 'cash', trx_id: null,
    paid_at: '2025-08-20T06:00:00+00:00', note: 'Paid in Kaarbar (bill SS0945)', source: 'kaarbar_bill',
    created_by_username: 'kaarbar', updated_by_username: null,
  },
  {
    id: 'b7400000-0000-4000-8000-0000000000a2', order_id: ORDER_ID, kind: 'payment', amount: 500, method: 'other', trx_id: null,
    paid_at: '2026-12-01T06:00:00+00:00', note: 'Part of the previous-balance payment of 1 Dec 2026', source: 'previous_payment',
    created_by_username: 'naeem', updated_by_username: null,
  },
  {
    id: 'b7400000-0000-4000-8000-0000000000a3', order_id: ORDER2_ID, kind: 'payment', amount: 1200, method: 'cash', trx_id: null,
    paid_at: '2025-08-12T06:00:00+00:00', note: 'Paid in Kaarbar (bill SS0946)', source: 'kaarbar_bill',
    created_by_username: 'kaarbar', updated_by_username: null,
  },
];
const ITEMS = [
  {
    id: 'b7400000-0000-4000-8000-0000000000b1', order_id: ORDER_ID, product_id: null, variant_id: null,
    product_name: 'Test cleanser', variant_label: null, image_url: null, list_price: 2100, unit_price: 2015,
    quantity: 2, line_total: 4030, reason: 'other', reason_note: null, sold_unit: null,
  },
];

function reply(route: Route, rows: unknown[]) {
  const single = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object');
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify(single ? (rows[0] ?? null) : rows),
  });
}

/** The made-up old orders, their lines, payments and note. */
async function mockKaarbar(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/(orders|order_items|order_payments|order_private_notes)\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const p = url.searchParams;
    if (table === 'orders' && p.get('source') === 'eq.kaarbar') {
      if (p.get('select') === 'created_at') return reply(route, [{ created_at: '2025-08-12T06:00:00+00:00' }]);
      return reply(route, ORDERS);
    }
    if (table === 'orders' && p.get('order_number') === 'eq.SS0945') return reply(route, [{ id: ORDER_ID }]);
    if (table === 'orders' && p.get('id') === `eq.${ORDER_ID}`) return reply(route, [ORDERS[0]]);
    if (table === 'order_items' && p.get('order_id') === `eq.${ORDER_ID}`) return reply(route, ITEMS);
    if (table === 'order_payments' && p.get('order_id') === `eq.${ORDER_ID}`) return reply(route, PAYMENTS.filter((x) => x.order_id === ORDER_ID));
    if (table === 'order_payments' && (p.get('source') ?? '').startsWith('in.')) return reply(route, PAYMENTS);
    if (table === 'order_private_notes' && p.get('order_id') === `eq.${ORDER_ID}`) {
      return reply(route, [{ admin_note: 'Yeasin - (৳10,000/-);\n14 December 2025.' }]);
    }
    return route.fallback();
  });
  await page.route(/\/rest\/v1\/rpc\/order_profit(\?|$)/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'delivered', costed: true, items_missing_cost: 0, sale: 4030, cost: 2600, provisional: 0, delivery: 0,
        return_delivery_paid: 0, courier: 0, courier_known: true, courier_kind: 'none', courier_charge: 0, cod_fee: 0,
        bill_paid_separately: 0, profit: 1430, margin: 35.5, counted_at: '2025-08-20T06:00:00+00:00', filled_adjustments: 0,
        counted_month: '2025-08', courier_final: true, courier_estimate: false, created_at: '2025-08-20T06:00:00+00:00',
        delivered_at: '2025-08-20T06:00:00+00:00', missing_item_ids: [],
      }),
    })
  );
}

const WIDTHS = [
  { name: '390', width: 390, height: 844 },
  { name: '1280', width: 1280, height: 900 },
];

// Fix 179: one book. Older orders sit in the list like any other, no tag.
test('Orders list in Aug 2025: the older orders, with no tag of their own', async ({ page }) => {
  test.setTimeout(90_000);
  await mockKaarbar(page);
  await useSessionInPage(page, admin);
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w.width, height: w.height });
    await page.goto('/admin?tab=orders&month=2025-08');
    await expect(page.getByText('SS0945').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('SS0946').first()).toBeVisible();
    await expect(page.getByTestId('order-kaarbar-tag')).toHaveCount(0);
    await expect(page.locator('.adm-main')).not.toContainText('Kaarbar');
    await page.screenshot({ path: `${SHOTS}/orders-aug-2025-${w.name}.png` });
  }
});

test('an older order: no tag or line, the year on its date, its own payment editable, a balance share read-only, no Steadfast / customer cards', async ({ page }) => {
  test.setTimeout(90_000);
  await mockKaarbar(page);
  await useSessionInPage(page, admin);
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w.width, height: w.height });
    await page.goto('/admin/orders/SS0945');
    const rows = page.getByTestId('payment-row');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByTestId('order-kaarbar-line')).toHaveCount(0);
    await expect(page.getByTestId('order-kaarbar-tag')).toHaveCount(0);
    // Fix 179: a date from another year shows the year.
    await expect(page.locator('.n67-head__sub').first()).toContainText('20 Aug 2025');
    // The payment it came with reads and works like any payment.
    await expect(rows.nth(0)).toContainText('Paid, Cash');
    await expect(rows.nth(0)).toContainText('2025');
    await expect(rows.nth(0).getByRole('button', { name: /Edit payment/ })).toHaveCount(1);
    // A share of a balance payment stays read-only.
    await expect(rows.nth(1)).toContainText('Part of a balance payment, 1 Dec 2026');
    await expect(rows.nth(1).getByRole('button', { name: /Edit payment|Delete payment/ })).toHaveCount(0);
    await expect(page.locator('.adm-main')).not.toContainText('Kaarbar');
    await expect(page.getByTestId('fraud-card')).toHaveCount(0);
    await expect(page.getByTestId('note-to-customer')).toHaveCount(0);
    // Fix 167: the private note is a line of the Notes card; its text shows.
    expect(await page.getByTestId('order-private-note-text').textContent()).toBe('Yeasin - (৳10,000/-);\n14 December 2025.');
    await page.screenshot({ path: `${SHOTS}/kaarbar-order-${w.name}.png`, fullPage: true });
  }
});

test("Tamanna Bhuiyan's page: old orders in ORDERS, no Kaarbar tag; no Kaarbar import row on the profile", async ({ page }) => {
  test.setTimeout(90_000);
  const old = [
    ['SS1105', '2026-09-25', 5950], ['SS1039', '2026-07-24', 6951], ['SS1013', '2026-07-08', 15947],
    ['SS0976', '2026-05-18', 18092], ['SS0877', '2026-05-18', 6099], ['SS0907', '2026-01-19', 4860], ['SS0858', '2025-11-12', 5020],
  ] as const;
  await page.route(/\/rest\/v1\/rpc\/admin_customer_orders_v2(\?|$)/, async (route: Route) => {
    const real = await route.fetch();
    const rows = (await real.json()) as Record<string, unknown>[];
    const extra = old.map(([n, d, t], i) => ({
      id: `b7400000-0000-4000-8000-00000000c00${i}`, order_number: n, created_at: `${d}T06:00:00+00:00`,
      status: 'delivered', item_count: 2, total: t, due: 0,
    }));
    await route.fulfill({ response: real, json: [...rows.filter((r) => !String(r.order_number).startsWith('SS')), ...extra] });
  });
  await page.route(/\/rest\/v1\/rpc\/kaarbar_customer_old_bills(\?|$)/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(old.map(([n, d, t], i) => ({
        id: `b7400000-0000-4000-8000-00000000d00${i}`, kind: 'sale', bill_no: n === 'SS1105' ? '1105' : n, date: d,
        items_total: t, bill_discount: 0, delivery: 0, bill_total: t, paid_amount: t, due_amount: 0, note: null,
        merged_at: '2026-12-01T06:00:00+00:00', from_merge: true, order_id: `b7400000-0000-4000-8000-00000000c00${i}`,
        order_number: n, lines: [],
      }))),
    })
  );
  await useSessionInPage(page, admin);
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w.width, height: w.height });
    await page.goto(`/admin/customers/${encodeURIComponent(TAMANNA)}`);
    // A cold admin page plus the real orders answer: 20 s like the other admin pages.
    await expect(page.getByText('SS1105').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.cx-kb')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}/tamanna-customer-${w.name}.png`, fullPage: true });
    // Fix 74.1: OLD PURCHASES is on the profile page.
    await page.goto(`/admin/customers/${encodeURIComponent(TAMANNA)}/profile`);
    // Fix 179: the "Kaarbar import" row is gone from the profile.
    await expect(page.getByTestId('customer-more')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-row-kaarbar')).toHaveCount(0);
    await expect(page.getByTestId('merge-receipt')).toHaveCount(0);
  }
});
