import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, rpc, useSessionInPage, type TestSession } from './helpers/api';
import { openProfileRow } from './helpers/customerProfile';

// Fix 74.1: the new Customers list, customer page and profile page.
// Read only: nothing is saved. Before migration-071 is run on the shop,
// the number roles and Google photos are answered here (never a real
// Google photo: the picture host gets a 1-pixel placeholder).

const SHOTS = 'reports/fix-74-1-screens';
const PHOTO = 'https://lh3.googleusercontent.com/a/e2e-fix-74-1-placeholder';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let admin: TestSession;
let loginKeys: string[] = [];
/** Fix 87: the phone-only customer with the most orders, picked from the
 *  live list, so no real customer's number is written in this file. */
let phoneCustomer = '';

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  const list = await rpc<{ customer_key: string; order_count: number | null; hidden: boolean | null }[]>(admin.accessToken, 'admin_customers_v3');
  loginKeys = (list.data ?? []).map((r) => r.customer_key).filter((k) => k.startsWith('p:'));
  const phoneOnly = (list.data ?? [])
    .filter((r) => /^ph:01\d{9}$/.test(r.customer_key) && r.hidden !== true && Number(r.order_count ?? 0) >= 2)
    .sort((a, b) => Number(b.order_count ?? 0) - Number(a.order_count ?? 0));
  phoneCustomer = phoneOnly[0]?.customer_key ?? '';
  expect(phoneCustomer, 'a phone-only customer with orders').not.toBe('');
});

async function open(page: Page, path: string, width: number, theme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.route(/\/rest\/v1\/rpc\/admin_customer_contact_roles/, (route) => route.fulfill({ json: { delivery_phone: null, whatsapp_phone: null } }));
  await page.route(/\/rest\/v1\/rpc\/admin_customer_logins/, (route) =>
    route.fulfill({ json: loginKeys.map((k) => ({ customer_key: k, photo_url: PHOTO, provider: 'google', last_sign_in_at: null })) })
  );
  await page.route(/\/rest\/v1\/rpc\/admin_customer_wallets/, (route) => route.fulfill({ json: [] }));
  await page.route(/^https:\/\/lh3\.googleusercontent\.com\//, (route) => route.fulfill({ body: PIXEL, contentType: 'image/png' }));
  await useSessionInPage(page, admin);
  await page.goto(path);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The colour a CSS variable resolves to on the admin page. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.querySelector('.adm')?.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

/** Visible orange things (the brand colour) inside the viewport. */
async function orangeThings(page: Page): Promise<number> {
  return page.evaluate(() => {
    let n = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.adm-fpage *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > window.innerHeight) continue;
      // The admin orange (#f2592a) or the shop orange (#FF7A45).
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(el).backgroundColor);
      if (m && Number(m[1]) > 230 && Number(m[2]) > 80 && Number(m[2]) < 140 && Number(m[3]) < 90) n += 1;
    }
    return n;
  });
}

test('Customers list: a due customer shows the amount with "to receive" in red; the search is not cut', async ({ page }) => {
  await open(page, '/admin?tab=customers&cshow=due', 390);
  const row = page.getByTestId('customer-row').first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  const amount = row.getByTestId('customer-amount');
  await expect(amount).toHaveAttribute('data-tone', 'due', { timeout: 20_000 });
  await expect(amount).toContainText('to receive');
  await expect(amount).toContainText(/৳[\d,]+/);
  // Fix 74.3: the amount AND the words are the soft red.
  const red = await tokenColor(page, '--cx-due');
  await expect(amount.locator('.cx-amt__word')).toHaveCSS('color', red);
  await expect(amount.locator('.cx-amt__num')).toHaveCSS('color', red);
  await expect(page.getByTestId('customers-to-receive-total')).toContainText(/To receive from \d+ customers?/);
  const search = page.getByRole('searchbox', { name: 'Search customers' });
  expect((await search.boundingBox())?.width ?? 0).toBeGreaterThan(220);
  await expect(page.getByTestId('customer-sort')).toBeVisible();
  await noSideScroll(page);
});

test("a phone customer's page: four buttons, the bottom bar, orders with Bal; the bar never covers the last order", async ({ page }) => {
  await open(page, `/admin/customers/${encodeURIComponent(phoneCustomer)}`, 390);
  await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
  for (const id of ['customer-call', 'customer-whatsapp', 'customer-reminder', 'customer-statement']) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  await expect(page.getByTestId('customer-receive')).toHaveText('Receive payment');
  await expect(page.getByTestId('customer-new-order')).toHaveText('New order');
  await expect(page.getByTestId('customer-amount')).toBeVisible();
  const cards = page.getByTestId('customer-order');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  await expect(cards.first()).toContainText('Order #');
  await expect(page.getByTestId('customer-whatsapp')).toHaveAttribute('href', `https://wa.me/88${phoneCustomer.slice(3)}`);
  expect(await orangeThings(page), 'one orange thing on the screen (New order)').toBe(1);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = await cards.last().boundingBox();
  const bar = await page.getByTestId('customer-bottom-bar').boundingBox();
  expect(last && bar && last.y + last.height <= bar.y + 1, 'the bottom bar does not cover the last order').toBe(true);
  await noSideScroll(page);

  // The search inside her orders.
  const first = (await cards.first().locator('.cx-order__no').innerText()).replace('Order #', '').split(/\s/)[0];
  await page.getByRole('searchbox', { name: "Search this customer's orders" }).fill(first);
  await expect(cards).toHaveCount(1);
});

test('the profile page opens from the name and shows the numbers with Delivery / WhatsApp chips', async ({ page }) => {
  await open(page, `/admin/customers/${encodeURIComponent(phoneCustomer)}`, 390);
  await page.getByTestId('customer-open-profile').click();
  await expect(page).toHaveURL(new RegExp(`/admin/customers/ph%3A${phoneCustomer.slice(3)}/profile$`));
  await expect(page.getByTestId('customer-profile-page')).toBeVisible({ timeout: 20_000 });
  const numbers = page.getByTestId('customer-numbers');
  await expect(numbers).toBeVisible({ timeout: 20_000 });
  const main = numbers.getByTestId('customer-number').first();
  await expect(main.getByTestId('customer-number-delivery')).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByTestId('customer-number-whatsapp')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('customer-login-line')).toContainText('No login');
  await expect(page.getByTestId('customer-name-edit')).toBeVisible();
  // Fix 74.3: MONEY rows. Fix 179: the "Due with no order" row shows only
  // when some of the due is on no order (nobody's is today), and the
  // "Kaarbar import" row is gone.
  await expect(page.getByTestId('customer-due-card')).toHaveCount(0);
  await expect(page.getByTestId('customer-more')).toBeVisible();
  await expect(page.getByTestId('customer-row-kaarbar')).toHaveCount(0);
  await expect(page.getByText('Previous balance')).toHaveCount(0);
  await expect(page.getByTestId('customer-hide')).toBeVisible();
  await noSideScroll(page);
  await page.getByRole('button', { name: 'Back to customer' }).click();
  await expect(page.getByTestId('customer-page')).toBeVisible();
});

test('frame captures: list, customer page and profile at 390 and 1440, customer page in dark', async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [390, 1440]) {
    await open(page, '/admin?tab=customers', width);
    await expect(page.getByTestId('customer-row').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-amount').first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/list-${width}.png` });

    await open(page, `/admin/customers/${encodeURIComponent(phoneCustomer)}`, width);
    await expect(page.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/phone-customer-${width}.png` });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.screenshot({ path: `${SHOTS}/phone-customer-${width}-bottom.png` });

    await open(page, adminProfile(phoneCustomer), width);
    await expect(page.getByTestId('customer-numbers')).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/phone-customer-profile-${width}.png`, fullPage: true });
  }
  await open(page, `/admin/customers/${encodeURIComponent(phoneCustomer)}`, 390, 'dark');
  await expect(page.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: `${SHOTS}/phone-customer-390-dark.png` });
});

// Fix 74.3: the phone screens next to the approved mockup ("customers-v3").
test('Fix 74.3 frame captures at 390: list, a customer who owes, the profile (light and dark)', async ({ page }) => {
  test.setTimeout(180_000);
  const dir = 'reports/fix-74-3';
  mkdirSync(dir, { recursive: true });
  for (const theme of ['light', 'dark'] as const) {
    const end = theme === 'dark' ? '-dark' : '';
    await open(page, '/admin?tab=customers&cshow=due', 390, theme);
    const rows = page.getByTestId('customer-row');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-amount').first()).toHaveAttribute('data-tone', 'due', { timeout: 20_000 });
    // Every row the same height; the name line never wraps to a 3rd line.
    const heights = await rows.evaluateAll((els) => els.slice(0, 8).map((el) => Math.round(el.getBoundingClientRect().height)));
    expect(Math.max(...heights) - Math.min(...heights), `row heights ${heights.join(', ')}`).toBeLessThanOrEqual(1);
    await expect(page.getByTestId('customer-amount').first().locator('.cx-amt__num')).toHaveCSS('color', await tokenColor(page, '--cx-due'));
    await page.screenshot({ path: `${dir}/list${end}.png` });

    await rows.first().click();
    await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });
    // The name once (the top-bar title is for screen readers only); number and Gmail under it.
    await expect(page.locator('.adm-fpage__title')).toHaveClass(/visually-hidden/);
    await expect(page.getByTestId('customer-contact-line').first()).toBeVisible();
    await expect(page.getByTestId('customer-added-note')).toHaveCount(0);
    await expect(page.getByTestId('customer-amount').locator('.cx-amt__num')).toHaveCSS('color', await tokenColor(page, '--cx-due'));
    expect(await orangeThings(page), 'one orange thing on the customer page (New order)').toBe(1);
    await noSideScroll(page);
    await page.screenshot({ path: `${dir}/customer${end}.png` });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.getByTestId('customer-order').last().boundingBox();
    const bar = await page.getByTestId('customer-bottom-bar').boundingBox();
    expect(last && bar && last.y + last.height <= bar.y + 1, 'the bottom bar does not cover the last order').toBe(true);

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId('customer-open-profile').click();
    await expect(page.getByTestId('customer-profile-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-more')).toBeVisible({ timeout: 20_000 });
    // Fix 179: the row of what is owed on no order, only when it is not 0.
    const previousRow = page.getByTestId('customer-row-previous');
    const hasPrevious = (await previousRow.count()) > 0;
    if (hasPrevious) await expect(previousRow).toContainText(/Due with no order\s*৳[\d,]+/);
    expect(await orangeThings(page), 'nothing orange on the profile').toBe(0);
    await noSideScroll(page);
    await page.screenshot({ path: `${dir}/profile${end}.png`, fullPage: true });
    if (theme === 'light' && hasPrevious) {
      await openProfileRow(page, 'previous');
      await expect(page.getByTestId('customer-due-card')).toBeVisible({ timeout: 20_000 });
      await page.screenshot({ path: `${dir}/profile-money.png`, fullPage: true });
    }
  }
});

function adminProfile(key: string): string {
  return `/admin/customers/${encodeURIComponent(key)}/profile`;
}
