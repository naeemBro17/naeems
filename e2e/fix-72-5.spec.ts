import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { CORS, restAnswer } from './helpers/batch36';

// Fix 72.5: a payout whose order lines were never saved (the live 20 and
// 25 Nov 2026 payouts) reads "Needs checking", not "Matched", and says why.
// Every payout number is mocked; nothing is read from Steadfast.

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-72-5-screens';

let admin: TestSession;

test.beforeAll(async () => {
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

const line = {
  id: 'l1',
  payout_id: 'p-ok',
  consignment_id: '321957858',
  invoice: 'NM-3917',
  order_id: 'o1',
  cod_collected: 1000,
  delivery_charge: 105,
  cod_fee: 9,
  other_deduction: 0,
  net_paid: 886,
  expected_cod: 1000,
  match_status: 'matched',
  match_reason: null,
  note: null,
  line_kind: 'order',
};

const PAYOUTS = [
  { id: 'p-empty4', steadfast_payment_id: 'SFC-33478667', paid_at: '2026-11-24T18:12:32Z', total_amount: 15642, parcel_count: 4, steadfast_payout_items: [] },
  { id: 'p-empty1', steadfast_payment_id: 'SFC-33372895', paid_at: '2026-11-20T04:47:59Z', total_amount: 6836, parcel_count: 1, steadfast_payout_items: [] },
  { id: 'p-ok', steadfast_payment_id: 'SFC-33351521', paid_at: '2026-11-18T20:36:37Z', total_amount: 886, parcel_count: 1, steadfast_payout_items: [line] },
];

async function mock(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/steadfast_payouts\?/, (route) => {
    const id = /id=eq\.([^&]+)/.exec(route.request().url())?.[1];
    return restAnswer(route, id ? PAYOUTS.filter((p) => p.id === decodeURIComponent(id)) : PAYOUTS);
  });
  await page.route(/\/rest\/v1\/steadfast_sync_state\?/, (route) =>
    restAnswer(route, [{ current_balance: 0, balance_at: new Date().toISOString(), last_sync_at: null, last_sync_error: null }])
  );
  await page.route(/\/rest\/v1\/rpc\/steadfast_unpaid_orders/, (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' });
  });
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
}

for (const theme of ['light', 'dark'] as const) {
  test(`payouts with no saved lines read "Needs checking" with why, at 390 px (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 844 });
    await mock(page);
    await useSessionInPage(page, admin);
    await page.goto('/admin?tab=payouts');
    const list = page.getByTestId('payouts-list');
    await expect(list).toBeVisible({ timeout: 30_000 });
    const rows = list.getByRole('link');
    await expect(rows.nth(0)).toContainText('Needs checking');
    await expect(rows.nth(0)).toContainText("4 orders could not be linked: Steadfast's lines not saved yet, tap Refresh");
    await expect(rows.nth(1)).toContainText('Needs checking');
    await expect(rows.nth(1)).toContainText('1 order could not be linked');
    await expect(rows.nth(2)).toContainText('Matched');
    await expect(rows.nth(2).getByTestId('payout-check-line')).toHaveCount(0);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/payouts-list-390-${theme}.png` });

    await rows.nth(1).click();
    await expect(page).toHaveURL(/\/admin\/payouts\/p-empty1$/);
    await expect(page.getByTestId('payout-pill')).toHaveText('Needs checking');
    await expect(page.getByTestId('payout-check-line')).toContainText('1 order could not be linked');
    await expect(page.getByTestId('payout-no-lines')).toContainText('not saved yet');
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/payout-empty-390-${theme}.png`, fullPage: true });
  });
}
