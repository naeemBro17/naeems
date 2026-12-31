import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { blockAdTracking } from './helpers/tracking';

// Fix 170: ordering without login, at 390px in light and dark. The switch
// ('guest_checkout' = 'on') and place_guest_order are answered here, so the
// test works before migration-103 is run and NOTHING IS ORDERED: any real
// place_order call fails the test. Frames go to reports/fix-170-frames (not
// committed).

const SHOTS = 'reports/fix-170-frames';
const ORDER_ID = 'f1700000-0000-4000-8170-000000000001';
const TOKEN = 'f170'.repeat(16);

test.use({ serviceWorkers: 'block' });
test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The switch on, the visitor's door answered, every real order call caught. */
async function mockGuestShop(page: Page, realWrites: string[]): Promise<{ guestCalls: Record<string, unknown>[] }> {
  const guestCalls: Record<string, unknown>[] = [];
  await page.route(/\/rest\/v1\/app_settings\?/, async (route: Route) => {
    const url = route.request().url();
    if (route.request().method() !== 'GET' || /[?&]key=/.test(url)) return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return route.fulfill({ response });
    const rows = (body as { key: string; value: string | null }[]).filter((r) => r.key !== 'guest_checkout');
    await route.fulfill({ response, json: [...rows, { key: 'guest_checkout', value: 'on' }] });
  });
  await page.route(/\/rest\/v1\/rpc\/place_order/, async (route: Route) => {
    realWrites.push(route.request().url());
    await route.abort();
  });
  await page.route(/\/rest\/v1\/rpc\/place_guest_order/, async (route: Route) => {
    guestCalls.push((route.request().postDataJSON() ?? {}) as Record<string, unknown>);
    await route.fulfill({
      json: [{ order_id: ORDER_ID, order_number: 'NM-F170', total: 1070, discount: 0, advance_discount: 0, claim_token: TOKEN }],
    });
  });
  await page.route(/\/rest\/v1\/orders\?select=buys_later/, (route: Route) => route.fulfill({ json: { buys_later: false } }));
  return { guestCalls };
}

for (const theme of ['light', 'dark'] as const) {
  test(`order without login at 390px (${theme}): cart line, no login sheet, Your area, Continue, Order placed with Keep this order`, async ({ browser }) => {
    test.setTimeout(150_000);
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: theme,
      serviceWorkers: 'block',
      baseURL: test.info().project.use.baseURL,
    });
    const page = await ctx.newPage();
    await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
    await blockAdTracking(page);
    const realWrites: string[] = [];
    const { guestCalls } = await mockGuestShop(page, realWrites);

    await page.goto('/shop');
    await page.waitForSelector('.product-card', { timeout: 30_000 });
    await page.getByRole('button', { name: /^Add .* to cart$/ }).first().click();

    await page.goto('/cart');
    await expect(page.getByTestId('delivery-fee-line').first()).toContainText(/Delivery ৳\s?\d+ in Dhaka, ৳\s?\d+ outside/, { timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/${theme}-01-cart.png`, fullPage: true });

    // Fix 175: she is asked to log in first; closed once, "without login" is there.
    await page.getByRole('button', { name: 'Checkout' }).click();
    await expect(page.getByTestId('login-invite')).toBeVisible();
    await expect(page.getByTestId('login-invite-skip')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('login-invite')).toHaveCount(0);
    await page.getByRole('button', { name: 'Checkout' }).click();
    await page.getByTestId('login-invite-skip').click();
    await expect(page).toHaveURL(/\/checkout\/delivery/, { timeout: 15_000 });
    await expect(page.getByText('Almost done!')).toHaveCount(0);
    await expect(page.getByTestId('delivery-page')).not.toHaveAttribute('data-mode', 'loading', { timeout: 30_000 });
    await expect(page.getByTestId('guest-login')).toBeVisible();
    await expect(page.getByText('Takes less than a minute. No login needed.')).toBeVisible();
    await expect(page.locator('#delivery-division')).toHaveCount(0);
    await expect(page.getByText('Save this address as')).toHaveCount(0);
    await noSideScroll(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${theme}-02-delivery-empty.png`, fullPage: true });

    await page.getByTestId('delivery-zone').first().click();
    await page.getByLabel(/Full name/).fill('E2E F170 Guest');
    await page.getByLabel(/Phone number/).fill('01799990170');
    await page.locator('#delivery-thana').click();
    await expect(page.locator('.sheet-title', { hasText: 'Find your area' })).toBeVisible();
    await page.locator('.picker-sheet__search input').fill('Mirpur');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${theme}-03-area-search.png` });
    const area = (await page.locator('.picker-sheet__row .picker-sheet__row-label').first().innerText()).trim();
    await page.locator('.picker-sheet__row').first().click();
    await expect(page.locator('#delivery-thana')).toHaveText(new RegExp(`^${area}, .+`));
    await page.getByLabel(/House \/ road \/ landmark/).fill('House 1, Road 1, test landmark');
    await page.waitForTimeout(400);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/${theme}-04-delivery-filled.png`, fullPage: true });

    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/checkout\/summary/, { timeout: 15_000 });
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page).toHaveURL(/\/checkout\/success/, { timeout: 15_000 });

    expect(guestCalls).toHaveLength(1);
    expect(guestCalls[0].p_phone).toBe('01799990170');
    expect(guestCalls[0].p_thana).toBe(area);
    expect(String(guestCalls[0].p_district)).not.toBe('');
    expect(guestCalls[0]).not.toHaveProperty('p_store_wallet');

    const actions = page.getByTestId('placed-actions');
    await expect(actions).toBeVisible({ timeout: 15_000 });
    await expect(actions.getByText('View my order')).toHaveCount(0);
    await expect(page.getByTestId('guest-keep')).toContainText('Keep this order in your account');
    await expect(page.getByTestId('guest-keep').getByRole('button', { name: /Continue with Google/ })).toBeVisible();
    const claims = await page.evaluate(() => window.localStorage.getItem('nph_guest_claims'));
    expect(JSON.parse(claims ?? '[]')).toEqual([{ order_id: ORDER_ID, token: TOKEN }]);
    // The Order placed animation settles first.
    await page.waitForTimeout(4000);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/${theme}-05-placed.png`, fullPage: true });

    expect(realWrites, 'no real order call may reach the shop').toEqual([]);
    await ctx.close();
  });
}
