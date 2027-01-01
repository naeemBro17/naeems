import { mkdirSync, readFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { select } from './helpers/api';
import { mockGuestCheckoutOff } from './helpers/guestCheckout';
import { E2E_ADMIN_EMAIL, E2E_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 149 Part A: the new Delivery Details page (/checkout/delivery).
// As a guest: addresses are kept in this browser only, so nothing is saved
// on the database and no order is placed (the test stops on the Payment
// step). The database part (customer_addresses: only the owner's rows, at
// most 5) runs in e2e/sql/fix-149.sql inside one transaction that is always
// rolled back.

const SHOTS = 'reports/fix-149-frames';
const ADDRESSES_KEY = 'naeems.addresses.v1';

test.use({ serviceWorkers: 'block' });

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

async function inStockProductId(): Promise<string> {
  const res = await select<{ id: string }[]>(
    null,
    'products_view?select=id&is_active=eq.true&stock_status=eq.in_stock&stock_quantity=is.null&order=name.asc&limit=1'
  );
  const id = res.data?.[0]?.id;
  expect(id, 'a live in-stock product').toBeTruthy();
  return id as string;
}

async function seedCart(page: Page, productId: string): Promise<void> {
  await page.evaluate((id) => {
    window.localStorage.setItem(
      'nph_cart',
      JSON.stringify([{ productId: id, variantId: null, variantLabel: null, quantity: 1, priceAtAdd: 100 }])
    );
  }, productId);
}

async function openDelivery(page: Page, mode: 'first' | 'saved' | 'adding'): Promise<void> {
  await page.goto('/checkout/delivery');
  await expect(page.getByTestId('delivery-page')).toHaveAttribute('data-mode', mode, { timeout: 30_000 });
}

/** Light and dark pictures (top, and scrolled to the end), animations finished. */
async function shots(page: Page, name: string, width: number): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}.png`, animations: 'disabled' });
    // What a phone shows scrolled to the end (the sticky button below the last part).
    if (await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 4)) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}-bottom.png`, animations: 'disabled' });
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide, 'no sideways scrolling').toBeLessThanOrEqual(0);
}

async function pickFirst(page: Page, field: 'division' | 'district' | 'thana'): Promise<void> {
  await page.locator(`#delivery-${field}`).click();
  await page.locator('.picker-sheet__row').first().click();
  await expect(page.locator('.picker-sheet__row')).toHaveCount(0);
}

const headline = (page: Page) => page.getByTestId('delivery-headline').locator('h2');

/** The van's distance from the end of the Delivery bar (0 = at the end). */
async function vanGap(page: Page): Promise<number> {
  await page.waitForTimeout(650);
  return page.evaluate(() => {
    const step = document.querySelector('.checkout-stepper__step--on');
    const van = document.querySelector('[data-testid="checkout-van"]');
    if (!step || !van) return 999;
    return Math.round(step.getBoundingClientRect().right - van.getBoundingClientRect().right);
  });
}

/** A real finger (CDP touch events), so the browser's own scrolling runs. */
async function swipe(cdp: CDPSession, x: number, y: number, dy: number): Promise<void> {
  const steps = 12;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / steps }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('guest: first visit fills the form (headline, van, country code), the address is remembered as a card, Edit / Add / Delete work, Continue goes to Payment', async ({ page }) => {
  // Fix 170: these are the Fix 149 guest screens (saved cards), not the
  // order-without-login form, so that switch is answered Off here.
  await mockGuestCheckoutOff(page);
  test.setTimeout(180_000);
  const productId = await inStockProductId();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/shop');
  await seedCart(page, productId);
  await page.evaluate((key) => window.localStorage.removeItem(key), ADDRESSES_KEY);

  // ---- First visit: the empty form.
  await openDelivery(page, 'first');
  await expect(headline(page)).toHaveText('Where should we deliver?');
  await expect(page.getByTestId('delivery-zone')).toHaveCount(2);
  await expect(page.locator('.cc span')).toHaveText('BD +880');
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeVisible();
  await expect(page.getByTestId('add-address')).toHaveCount(0);
  await noSidewaysScroll(page);
  expect(await vanGap(page), 'the van waits at the start').toBeGreaterThan(80);
  await shots(page, 'first-empty', 390);

  // Continue with nothing filled: every cell is marked, the name gets the focus.
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/checkout\/delivery$/);
  await expect(page.locator('.dd .c.bad')).toHaveCount(6);
  await expect(page.getByText('Full name is required')).toBeVisible();
  await expect(page.locator('#delivery-name')).toBeFocused();

  // ---- Mid-fill.
  await page.getByLabel(/Full name/).fill('E2E Fix 149');
  await expect(headline(page)).toHaveText('Looking good so far.');
  await expect(page.locator('#delivery-name').locator('xpath=..')).toHaveClass(/\bok\b/);
  await expect(page.locator('#delivery-name').locator('xpath=..')).not.toHaveClass(/\bbad\b/);

  // A US number is wrong for Bangladesh, right once United States is chosen.
  const phoneCell = page.locator('.dd .c', { has: page.locator('#delivery-phone') });
  await page.getByLabel(/Phone number/).fill('4155551234');
  await expect(phoneCell).not.toHaveClass(/\bok\b/);
  await page.getByTestId('delivery-country').selectOption('US');
  await expect(page.locator('.cc span')).toHaveText('US +1');
  await expect(phoneCell).toHaveClass(/\bok\b/);
  await page.getByTestId('delivery-country').selectOption('BD');
  await expect(phoneCell).not.toHaveClass(/\bok\b/);
  await page.getByLabel(/Phone number/).fill('01712345678');
  await expect(phoneCell).toHaveClass(/\bok\b/);
  await shots(page, 'mid-fill', 390);

  // ---- All filled.
  await pickFirst(page, 'division');
  await pickFirst(page, 'district');
  await pickFirst(page, 'thana');
  await page.getByLabel(/House \/ road \/ landmark/).fill('House 1, Road 2, near the test landmark');
  await expect(headline(page)).toHaveText('All set.');
  await expect(page.locator('.dd .c.bad')).toHaveCount(0);
  await expect(page.locator('.go button')).toHaveClass(/pulse/);
  expect(Math.abs(await vanGap(page)), 'the van reaches the end of the Delivery bar').toBeLessThanOrEqual(2);
  await noSidewaysScroll(page);

  // The sticky button never covers the last thing on the page.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(200);
  const cover = await page.evaluate(() => {
    const last = document.querySelector('.dd main')?.lastElementChild?.getBoundingClientRect();
    const go = document.querySelector('.dd .go')?.getBoundingClientRect();
    return last && go ? Math.round(go.top - last.bottom) : -999;
  });
  expect(cover, 'the last field sits above the Continue button').toBeGreaterThanOrEqual(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shots(page, 'all-filled', 390);

  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/checkout\/summary/, { timeout: 20_000 });

  // ---- Next visit: the address is a picked card.
  await openDelivery(page, 'saved');
  await expect(headline(page)).toHaveText('Welcome back.');
  const cards = page.getByTestId('saved-address');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('E2E Fix 149');
  await expect(cards.first()).toContainText('+880 1712 345678');
  await expect(cards.first()).toContainText('Home');
  await expect(cards.first().locator('input[type="radio"]')).toBeChecked();
  await expect(page.getByTestId('add-address')).toHaveText(/Add another address/);
  expect(Math.abs(await vanGap(page))).toBeLessThanOrEqual(2);
  await noSidewaysScroll(page);

  // ---- Add a second one (Office).
  await page.getByTestId('add-address').click();
  await expect(page.getByTestId('delivery-page')).toHaveAttribute('data-mode', 'adding');
  await expect(page.getByRole('button', { name: 'Use a saved address' })).toBeVisible();
  await expect(page.locator('.chip input[value="other"]')).toBeChecked();
  await page.getByLabel(/Full name/).fill('E2E Fix 149 Office');
  await page.getByLabel(/Phone number/).fill('01812345678');
  await pickFirst(page, 'division');
  await pickFirst(page, 'district');
  await pickFirst(page, 'thana');
  await page.getByLabel(/House \/ road \/ landmark/).fill('Office tower, Road 9');
  await page.locator('.chip', { hasText: 'Office' }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/checkout\/summary/, { timeout: 20_000 });

  await openDelivery(page, 'saved');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText('E2E Fix 149 Office');
  await expect(cards.first()).toContainText('Office');
  await expect(cards.first().locator('input[type="radio"]')).toBeChecked();
  await shots(page, 'saved-cards', 390);

  // Picking the other card works, and a finger resting on a card still
  // scrolls the page (a short screen, so there is something to scroll).
  await cards.nth(1).click({ position: { x: 30, y: 30 } });
  await expect(cards.nth(1).locator('input[type="radio"]')).toBeChecked();
  await page.setViewportSize({ width: 390, height: 520 });
  const cdp = await page.context().newCDPSession(page);
  const cardBox = await cards.first().boundingBox();
  expect(cardBox).not.toBeNull();
  const before = await page.evaluate(() => window.scrollY);
  await swipe(cdp, (cardBox?.x ?? 0) + 60, (cardBox?.y ?? 0) + 40, -220);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.scrollY), 'the page scrolls with a finger on a card').toBeGreaterThan(before);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));

  // ---- Edit the first card.
  await cards.first().getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByTestId('delivery-page')).toHaveAttribute('data-mode', 'editing');
  await expect(page.getByLabel(/Full name/)).toHaveValue('E2E Fix 149 Office');
  await expect(page.locator('.chip input[value="office"]')).toBeChecked();
  await shots(page, 'editing', 390);
  await page.getByLabel(/Full name/).fill('E2E Fix 149 Office Edited');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/checkout\/summary/, { timeout: 20_000 });
  await openDelivery(page, 'saved');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText('E2E Fix 149 Office Edited');

  // ---- Delete needs a second tap.
  await cards.first().getByRole('button', { name: 'Edit' }).click();
  const del = page.getByTestId('delete-address');
  await expect(del).toHaveText('Delete this address');
  await del.click();
  await expect(del).toHaveText('Tap again to delete');
  await del.click();
  await expect(page.getByTestId('delivery-page')).toHaveAttribute('data-mode', 'saved');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('E2E Fix 149');
  const kept = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '[]').length, ADDRESSES_KEY);
  expect(kept).toBe(1);

  // ---- Narrow phone (340 px): saved cards, then a first-time filled form.
  await page.setViewportSize({ width: 340, height: 760 });
  await noSidewaysScroll(page);
  await shots(page, 'saved-cards', 340);
  await page.evaluate((key) => {
    window.localStorage.removeItem(key);
    window.sessionStorage.removeItem('naeems.deliveryDraft');
  }, ADDRESSES_KEY);
  await openDelivery(page, 'first');
  await page.getByLabel(/Full name/).fill('E2E Fix 149 With A Rather Long Name');
  await page.getByLabel(/Phone number/).fill('01712345678');
  await pickFirst(page, 'division');
  await pickFirst(page, 'district');
  await pickFirst(page, 'thana');
  await page.getByLabel(/House \/ road \/ landmark/).fill('House 1, Road 2, near the test landmark');
  await expect(headline(page)).toHaveText('All set.');
  await noSidewaysScroll(page);
  await shots(page, 'first-filled', 340);
  await page.evaluate((key) => window.localStorage.removeItem(key), ADDRESSES_KEY);
});

test('guest: a foreign number is saved with its country code and comes back on the card', async ({ page }) => {
  // Fix 170: these are the Fix 149 guest screens (saved cards), not the
  // order-without-login form, so that switch is answered Off here.
  await mockGuestCheckoutOff(page);
  test.setTimeout(120_000);
  const productId = await inStockProductId();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/shop');
  await seedCart(page, productId);
  await page.evaluate((key) => window.localStorage.removeItem(key), ADDRESSES_KEY);
  await openDelivery(page, 'first');
  await page.getByLabel(/Full name/).fill('E2E Fix 149 Abroad');
  await page.getByTestId('delivery-country').selectOption('US');
  await page.getByLabel(/Phone number/).fill('4155551234');
  await pickFirst(page, 'division');
  await pickFirst(page, 'district');
  await pickFirst(page, 'thana');
  await page.getByLabel(/House \/ road \/ landmark/).fill('House 5, Road 5');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/checkout\/summary/, { timeout: 20_000 });
  await expect(page.getByText('+14155551234')).toBeVisible();
  await openDelivery(page, 'saved');
  await expect(page.getByTestId('saved-address').first()).toContainText('+1 4155551234');
  await page.getByTestId('saved-address').first().getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('.cc span')).toHaveText('US +1');
  await expect(page.getByLabel(/Phone number/)).toHaveValue('4155551234');
  await page.evaluate((key) => window.localStorage.removeItem(key), ADDRESSES_KEY);
});

test('database: a customer reads and changes only their own addresses, at most 5 (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_EMAIL || !E2E_ADMIN_EMAIL, 'Needs the customer and admin test accounts in .env.e2e.');
  const migration = readFileSync('supabase/migration-091-fix149-customer-addresses.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-149.sql', 'utf8')
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL)
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(9);
});
