import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';

// Fix 150: the Receive payment sheet, payment rows on the customer page and
// "Part of Payment #N" on the order page, at 390px in light and dark.
// NOTHING IS SAVED: the customer, their orders and payments are made up and
// answered here; customer_receive_payment / customer_delete_payment /
// admin_add_order_payment are answered here too (a real call fails the test).
// The order page uses a real order but only its payment lines are answered
// here, and only the payments box is captured.

const SHOTS = 'reports/fix-150-frames';
const KEY = 'ph:01799991501';

const ids = {
  ss: '00000000-0000-4000-8150-000000000001',
  a: '00000000-0000-4000-8150-000000000002',
  b: '00000000-0000-4000-8150-000000000003',
  c: '00000000-0000-4000-8150-000000000004',
  pay: '00000000-0000-4000-8150-0000000000aa',
};

interface FakeOrder {
  id: string;
  order_number: string;
  created_at: string;
  status: string;
  item_count: number;
  total: number;
  due: number;
  note: string | null;
  source: string;
}

function fakeOrders(paid: boolean): FakeOrder[] {
  const o = (id: string, order_number: string, created_at: string, total: number, due: number, source = 'shop'): FakeOrder => ({
    id,
    order_number,
    created_at,
    status: 'delivered',
    item_count: 2,
    total,
    due: paid ? 0 : due,
    note: null,
    source,
  });
  const older = Array.from({ length: 6 }, (_, i) =>
    o(`00000000-0000-4000-8150-0000000001${String(i).padStart(2, '0')}`, `NM-30${10 + i}`, `2026-08-${String(20 - i).padStart(2, '0')}T08:00:00Z`, 1200 + i * 10, 0)
  );
  return [
    o(ids.c, 'NM-3320', '2026-12-20T08:00:00Z', 1750, 850),
    o(ids.b, 'NM-3314', '2026-12-10T08:00:00Z', 1490, 1490),
    o(ids.a, 'NM-3310', '2026-11-30T08:00:00Z', 750, 750),
    o(ids.ss, 'SS-0012', '2026-09-01T08:00:00Z', 650, 650, 'kaarbar'),
    ...older,
  ];
}

const part = (id: string, order_id: string, amount: number, note = 'Part of Payment #40') => ({
  id,
  order_id,
  kind: 'payment',
  amount,
  method: 'bkash',
  source: 'manual',
  note,
  customer_payment_id: ids.pay,
});

function fakePayments(paid: boolean) {
  const direct = { id: 'f1500000-0000-4000-8150-000000000010', order_id: ids.c, kind: 'payment', amount: 900, method: 'cash', source: 'manual', note: null, customer_payment_id: null };
  if (!paid) return [direct];
  return [
    direct,
    part('f1500000-0000-4000-8150-000000000011', ids.ss, 650),
    part('f1500000-0000-4000-8150-000000000012', ids.a, 750),
    part('f1500000-0000-4000-8150-000000000013', ids.b, 1490),
    part('f1500000-0000-4000-8150-000000000014', ids.c, 850),
    part('f1500000-0000-4000-8150-000000000015', ids.c, 1260, 'Part of Payment #40, extra to the wallet'),
    { id: 'f1500000-0000-4000-8150-000000000016', order_id: ids.c, kind: 'refund', amount: 1260, method: 'store_wallet', source: 'store_wallet', note: null, customer_payment_id: null },
  ];
}

const header = {
  id: ids.pay,
  number: 40,
  amount: 5000,
  method: 'bkash',
  paid_at: '2026-12-22T09:00:00Z',
  note: '৳1,260 went to the wallet',
  mode: 'oldest',
  created_by_username: 'naeem',
};

let admin: TestSession;
const realWrites: string[] = [];

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(() => {
  expect(realWrites, 'no real payment call may reach the shop').toEqual([]);
});

/** Every read of this made-up customer, and every payment write, answered here. */
async function mockCustomer(page: Page, opts: { paid: boolean; ready: boolean }): Promise<void> {
  const block = (name: string) => (route: Route) => {
    realWrites.push(name);
    return route.fulfill({ status: 500, json: { message: 'blocked by the test' } });
  };
  await page.route(/\/rest\/v1\/rpc\/admin_add_order_payment/, block('admin_add_order_payment'));
  await page.route(/\/rest\/v1\/rpc\/money_add_due_payment/, block('money_add_due_payment'));
  await page.route(/\/rest\/v1\/rpc\/customer_delete_payment/, block('customer_delete_payment'));
  await page.route(/\/rest\/v1\/rpc\/admin_customers_v3/, (route) =>
    route.fulfill({
      json: [
        {
          customer_key: KEY,
          profile_id: null,
          full_name: 'E2E Fix150 Customer',
          email: '',
          phone: '01799991501',
          order_count: 10,
          total_spent: 12000,
          last_order_at: '2026-12-20T08:00:00Z',
          joined_at: null,
          total_due: opts.paid ? 0 : 3740,
          hidden: false,
          note: null,
          alt_phone: null,
          added_by_hand: false,
          all_orders: 10,
        },
      ],
    })
  );
  await page.route(/\/rest\/v1\/rpc\/admin_customer_orders_v3/, (route) => route.fulfill({ json: fakeOrders(opts.paid) }));
  await page.route(/\/rest\/v1\/rpc\/money_customer_dues/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/rpc\/store_wallet_customer/, (route) => route.fulfill({ json: { open: true, balance: opts.paid ? 1260 : 0, waiting: [] } }));
  await page.route(/\/rest\/v1\/rpc\/admin_customer_contact_roles/, (route) => route.fulfill({ json: { delivery_phone: null, whatsapp_phone: null } }));
  await page.route(/\/rest\/v1\/rpc\/admin_customer_wallets/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/order_payments\?/, (route) =>
    opts.ready
      ? route.fulfill({ json: fakePayments(opts.paid) })
      : route.fulfill({ status: 400, json: { code: '42703', message: 'column order_payments.customer_payment_id does not exist' } })
  );
  await page.route(/\/rest\/v1\/customer_payments\?/, (route) =>
    opts.ready
      ? route.fulfill({ json: opts.paid ? [header] : [] })
      : route.fulfill({ status: 404, json: { code: 'PGRST205', message: "Could not find the table 'public.customer_payments'" } })
  );
  await page.route(/\/rest\/v1\/rpc\/customer_receive_payment/, (route) =>
    route.fulfill({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function public.customer_receive_payment' } })
  );
}

async function openCustomer(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  await useSessionInPage(page, admin);
  await page.goto(`/admin/customers/${encodeURIComponent(KEY)}`);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** How many things inside `selector` are painted in the brand orange. */
async function orangeCount(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return -1;
    const probe = document.createElement('span');
    probe.style.color = 'var(--adm-or)';
    root.appendChild(probe);
    const orange = getComputedStyle(probe).color;
    probe.remove();
    let n = 0;
    for (const el of root.querySelectorAll('*')) {
      const s = getComputedStyle(el);
      if (s.backgroundColor === orange || (s.color === orange && (el.textContent ?? '').trim() !== '')) n += 1;
    }
    return n;
  }, selector);
}

for (const theme of ['light', 'dark'] as const) {
  test(`Receive payment sheet: oldest first and choose orders (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await mockCustomer(page, { paid: false, ready: true });
    await openCustomer(page, theme);
    await page.getByTestId('customer-receive').click();
    const sheet = page.getByTestId('customer-receive-sheet');
    await expect(sheet).toBeVisible();

    // Prefilled with everything due, oldest first, Kaarbar included.
    await expect(page.getByTestId('spread-amount')).toHaveValue('3740');
    await expect(page.getByTestId('spread-line')).toHaveCount(4);
    await expect(page.getByTestId('spread-line').first()).toContainText('SS-0012');
    await expect(page.getByTestId('spread-line').first()).toContainText('Kaarbar');
    await page.getByTestId('spread-amount').fill('5000');
    await expect(page.getByTestId('spread-wallet')).toContainText('৳1,260');
    await expect(page.getByTestId('customer-receive-save')).toHaveText('Receive ৳5,000');
    await noSideScroll(page);
    expect(await orangeCount(page, '[data-testid="customer-receive-sheet"]')).toBe(1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/sheet-oldest-first-390-${theme}.png` });

    await page.getByTestId('spread-chosen').click();
    await expect(page.getByTestId('spread-choose-line')).toHaveCount(4);
    await expect(page.getByTestId('spread-amount')).toHaveAttribute('readonly', '');
    await page.getByLabel('Pay order #SS-0012').uncheck();
    await page.getByLabel('Amount for order #NM-3314').fill('1000');
    await expect(page.getByTestId('spread-amount')).toHaveValue('2600');
    await expect(page.getByTestId('customer-receive-save')).toHaveText('Receive ৳2,600');
    await noSideScroll(page);
    expect(await orangeCount(page, '[data-testid="customer-receive-sheet"]')).toBe(1);
    await page.screenshot({ path: `${SHOTS}/sheet-choose-orders-390-${theme}.png` });
  });

  test(`Customer page: payment row collapsed, expanded, and the orders it paid (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await mockCustomer(page, { paid: true, ready: true });
    await openCustomer(page, theme);
    const row = page.getByTestId('customer-payment');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Payment #40');
    await expect(row).toContainText('+৳5,000');
    // Collapsed by default.
    const toggle = page.getByTestId('customer-payment-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('customer-payment-body')).toBeHidden();
    const box = await toggle.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    // Mixed in by date, newest first: Payment #40 (22 Dec) sits above NM-3320 (20 Dec).
    const firstCard = page.locator('[data-testid="customer-orders"] > *').first();
    await expect(firstCard).toHaveAttribute('data-testid', 'customer-payment');
    // An order paid by it, with the direct cash payment first.
    const paidBy = page.getByTestId('customer-order-paid-by');
    await expect(paidBy).toHaveCount(4);
    await expect(paidBy.first()).toContainText('Paid by Cash ৳900 · Payment #40 ৳850');
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/customer-payment-collapsed-390-${theme}.png` });

    // Vertical scroll still works with the pointer resting on the payment row.
    await row.hover();
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
    const touchAction = await row.evaluate((el) => getComputedStyle(el).touchAction);
    expect(touchAction).not.toBe('none');
    await page.evaluate(() => window.scrollTo(0, 0));

    // Tapping "Payment #40" on an order opens and shows the payment.
    await page.getByTestId('customer-order-paid-by-payment').last().click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const body = page.getByTestId('customer-payment-body');
    await expect(body).toBeVisible();
    await expect(body).toContainText('Received in bKash');
    await expect(body).toContainText('৳1,260 to wallet');
    await expect(body).toContainText('#SS-0012');
    await expect(body).toContainText('To wallet');
    await expect(page.getByTestId('customer-payment-delete')).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/customer-payment-expanded-390-${theme}.png` });
    await paidBy.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/order-paid-by-payment-390-${theme}.png` });

    // Delete asks to type the amount (the real delete is answered by the test).
    await page.getByTestId('customer-payment-delete').click();
    await expect(page.getByTestId('confirm-sheet')).toBeVisible();
    await expect(page.getByTestId('confirm-sheet-confirm')).toBeDisabled();
    await page.getByTestId('confirm-sheet-input').fill('5000');
    await expect(page.getByTestId('confirm-sheet-confirm')).toBeEnabled();
    await page.screenshot({ path: `${SHOTS}/delete-payment-confirm-390-${theme}.png` });

    // Collapse again.
    await page.keyboard.press('Escape');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test(`Migration not run yet: the sheet says so and keeps the old one-order flow (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await mockCustomer(page, { paid: false, ready: false });
    await openCustomer(page, theme);
    await expect(page.getByTestId('customer-payment')).toHaveCount(0);
    await page.getByTestId('customer-receive').click();
    await expect(page.getByTestId('spread-not-ready')).toHaveText(
      'Payment spreading is not switched on yet. Ask your developer to run the latest database update.'
    );
    // The old list: website orders only, one at a time.
    await expect(page.getByTestId('customer-pay-order')).toHaveCount(3);
    await expect(page.getByTestId('spread-oldest')).toHaveCount(0);
    await expect(page.getByTestId('customer-receive-save')).toHaveText('Save payment');
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/sheet-not-switched-on-390-${theme}.png` });
  });

  test(`Function missing at save time: the sheet switches to the old flow, nothing saved (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    // The table reads work, but the function is missing (PGRST202).
    await mockCustomer(page, { paid: false, ready: true });
    await openCustomer(page, theme);
    await page.getByTestId('customer-receive').click();
    await expect(page.getByTestId('spread-oldest')).toBeVisible();
    await page.getByTestId('customer-receive-save').click();
    await expect(page.getByTestId('spread-not-ready')).toBeVisible();
    await expect(page.getByTestId('customer-pay-order')).toHaveCount(3);
    await expect(page.getByTestId('customer-receive-sheet')).toBeVisible();
  });
}

test('Order page: a part of a customer payment says "Part of Payment #N" and has no Edit / Delete (390px)', async ({ page }) => {
  test.setTimeout(120_000);
  const found = await select<{ id: string; order_number: string; total: number }[]>(
    admin.accessToken,
    'orders?select=id,order_number,total&source=neq.kaarbar&status=eq.delivered&order=created_at.desc&limit=1'
  );
  const order = found.data?.[0];
  expect(order, 'a delivered order to open').toBeTruthy();
  if (!order) return;
  await page.route(/\/rest\/v1\/order_payments\?/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'f1500000-0000-4000-8150-000000000021',
          order_id: order.id,
          kind: 'payment',
          amount: Number(order.total),
          method: 'bkash',
          trx_id: null,
          paid_at: '2026-12-22T09:00:00Z',
          note: 'Part of Payment #40',
          source: 'manual',
          created_by_username: 'naeem',
          updated_by_username: null,
          customer_payment_id: ids.pay,
          customer_payments: { number: 40 },
        },
      ],
    })
  );
  await page.route(/\/rest\/v1\/rpc\/admin_(update|delete)_order_payment/, (route) => {
    realWrites.push('order payment change');
    return route.fulfill({ status: 500, json: { message: 'blocked by the test' } });
  });
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await useSessionInPage(page, admin);
    await page.goto(`/admin/orders/${encodeURIComponent(order.order_number)}`);
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    const line = page.getByTestId('payment-row').first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('payment-part-of')).toHaveText('Part of Payment #40 · bKash');
    await expect(line.getByRole('button', { name: /Edit payment|Delete payment/ })).toHaveCount(0);
    await expect(line).toContainText('Delete it on the customer’s page');
    await noSideScroll(page);
    const box = page.locator('section', { has: page.getByTestId('payment-row') }).first();
    await box.scrollIntoViewIfNeeded();
    await box.screenshot({ path: `${SHOTS}/order-page-part-of-payment-390-${theme}.png` });
  }
});
