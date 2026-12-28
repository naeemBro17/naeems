import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';

// Fix 161: Edit payment on the "COD via Steadfast" line shows the method as
// text with one line of help; an ordinary line keeps its method choice.
// NOTHING IS SAVED: a real delivered order is opened, but its payment lines
// are made up and answered here, and every payment write is blocked (a
// real call fails the test). Frames go to reports/fix-161-frames (not
// committed).

const SHOTS = 'reports/fix-161-frames';
const HELP = 'This is money Steadfast collected. To record an advance from the customer, use Add payment.';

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

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test('Edit payment: the Steadfast COD line has no method choice, a manual line keeps it (390px, light and dark)', async ({ page }) => {
  test.setTimeout(150_000);
  const found = await select<{ id: string; order_number: string; total: number }[]>(
    admin.accessToken,
    'orders?select=id,order_number,total&source=neq.kaarbar&status=eq.delivered&order=created_at.desc&limit=1'
  );
  const order = found.data?.[0];
  expect(order, 'a delivered order to open').toBeTruthy();
  if (!order) return;
  const total = Number(order.total);
  const advance = Math.min(300, Math.max(total - 1, 1));
  await page.route(/\/rest\/v1\/order_payments\?/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'f1610000-0000-4000-8161-000000000001',
          order_id: order.id,
          kind: 'payment',
          amount: advance,
          method: 'bkash',
          trx_id: 'F161TRX',
          paid_at: '2026-12-20T09:00:00Z',
          note: null,
          source: 'manual',
          created_by_username: 'naeem',
          updated_by_username: null,
          customer_payment_id: null,
          customer_payments: null,
        },
        {
          id: 'f1610000-0000-4000-8161-000000000002',
          order_id: order.id,
          kind: 'payment',
          amount: total - advance,
          method: 'cod_steadfast',
          trx_id: null,
          paid_at: '2026-12-22T09:00:00Z',
          note: 'Collected by Steadfast on delivery',
          source: 'steadfast_cod',
          created_by_username: null,
          updated_by_username: 'steadfast',
          customer_payment_id: null,
          customer_payments: null,
        },
      ],
    })
  );
  await page.route(/\/rest\/v1\/rpc\/admin_(add|update|delete)_order_payment/, (route) => {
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
    const rows = page.getByTestId('payment-row');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });

    // The Steadfast COD line.
    await rows.nth(1).getByRole('button', { name: /Edit payment/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Edit payment' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('group', { name: 'How it was paid' })).toHaveCount(0);
    await expect(sheet.getByTestId('pay-method-fixed')).toHaveText('COD via Steadfast');
    await expect(sheet.getByTestId('pay-cod-help')).toHaveText(HELP);
    await expect(sheet.locator('#pay-amount')).toBeEditable();
    await expect(sheet.locator('#pay-date')).toBeEditable();
    const fits = await sheet.getByTestId('pay-cod-help').evaluate((el) => {
      const help = el.getBoundingClientRect();
      const form = (el.closest('form') as HTMLElement).getBoundingClientRect();
      return { fits: help.left >= form.left - 0.5 && help.right <= form.right + 0.5, wraps: help.height > 20, scroll: el.scrollWidth <= el.clientWidth };
    });
    expect(fits).toEqual({ fits: true, wraps: true, scroll: true });
    await noSideScroll(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/edit-cod-line-390-${theme}.png` });
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();

    // An ordinary manual line: the method choice is still there.
    await rows.nth(0).getByRole('button', { name: /Edit payment/ }).click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('group', { name: 'How it was paid' })).toBeVisible();
    await expect(sheet.getByTestId('pay-cod-help')).toHaveCount(0);
    await expect(sheet.getByTestId('pay-method-fixed')).toHaveCount(0);
    await noSideScroll(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/edit-manual-line-390-${theme}.png` });
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeHidden();
  }
});
