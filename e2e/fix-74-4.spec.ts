import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, rpc, useSessionInPage, type TestSession } from './helpers/api';

// Fix 74.4: Customers on a computer (the list on the left, the open customer
// on the right) and the small phone items. Read only: nothing is saved.
// Google photos and number roles are answered here (never a real photo).

const SHOTS = 'reports/fix-74-4';
const PHOTO = 'https://lh3.googleusercontent.com/a/e2e-fix-74-4-placeholder';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let admin: TestSession;
let loginKeys: string[] = [];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  const list = await rpc<{ customer_key: string }[]>(admin.accessToken, 'admin_customers_v3');
  loginKeys = (list.data ?? []).map((r) => r.customer_key).filter((k) => k.startsWith('p:'));
});

async function open(page: Page, path: string, width: number, theme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.route(/\/rest\/v1\/rpc\/admin_customer_contact_roles/, (route) => route.fulfill({ json: { delivery_phone: null, whatsapp_phone: null } }));
  await page.route(/\/rest\/v1\/rpc\/admin_customer_logins/, (route) =>
    route.fulfill({ json: loginKeys.map((k) => ({ customer_key: k, photo_url: PHOTO, provider: 'google', last_sign_in_at: null })) })
  );
  await page.route(/^https:\/\/lh3\.googleusercontent\.com\//, (route) => route.fulfill({ body: PIXEL, contentType: 'image/png' }));
  await useSessionInPage(page, admin);
  await page.goto(path);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

/** Visible orange things (the brand colour) inside one part of the screen. */
async function orangeThings(page: Page, selector: string): Promise<number> {
  return page.evaluate((root) => {
    let n = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`${root} *`))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > window.innerHeight) continue;
      // The admin orange (#f2592a) or the shop orange (#FF7A45).
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(el).backgroundColor);
      if (m && Number(m[1]) > 230 && Number(m[2]) > 80 && Number(m[2]) < 140 && Number(m[3]) < 90) n += 1;
    }
    return n;
  }, selector);
}

function isOrange(color: string): boolean {
  const m = /rgba?\((\d+), (\d+), (\d+)/.exec(color);
  return m !== null && Number(m[1]) > 230 && Number(m[2]) > 80 && Number(m[2]) < 140 && Number(m[3]) < 90;
}

test('computer 1440: the list stays on the left, the chosen customer opens on the right', async ({ page }) => {
  test.setTimeout(150_000);
  await open(page, '/admin?tab=customers', 1440);
  const split = page.getByTestId('customers-split');
  await expect(split).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customers-detail-empty')).toContainText('Choose a customer on the left');
  const rows = page.getByTestId('customer-row');
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-amount').first()).toBeVisible({ timeout: 20_000 });
  expect.soft((await page.locator('.cx-split__list').boundingBox())?.width, 'the list column is 380px').toBe(380);
  await page.screenshot({ path: `${SHOTS}/customers-pc-empty.png` });

  // Only customers who owe money, then a search: the first one owes money.
  await page.getByRole('group', { name: 'Show customers' }).getByRole('button', { name: /To receive/ }).click();
  await expect(page).toHaveURL(/cshow=due/);
  const search = page.getByRole('searchbox', { name: 'Search customers' });
  await search.fill('a');
  await expect(page).toHaveURL(/cq=a/);
  await expect(rows.nth(1)).toBeVisible({ timeout: 20_000 });

  await rows.first().click();
  await expect(page).toHaveURL(/\/admin\/customers\/[^?]+\?.*cq=a/);
  await expect(page).toHaveURL(/cshow=due/);
  const customer = page.getByTestId('customer-page');
  await expect(customer).toBeVisible({ timeout: 20_000 });
  await expect(rows.nth(1)).toBeVisible();
  await expect(search).toHaveValue('a');
  await expect(rows.first().locator('a.cx-row')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('customers-detail-empty')).toHaveCount(0);

  await expect(customer.getByTestId('customer-stats')).toBeVisible({ timeout: 20_000 });
  const stats = await customer.locator('.cx-stat').count();
  expect(stats).toBeGreaterThanOrEqual(3);
  expect(stats).toBeLessThanOrEqual(4);
  await expect(customer.getByTestId('customer-profile-button')).toBeVisible();
  await expect(customer.locator('.adm-fpage__bar')).toBeHidden();
  await expect(customer.getByTestId('customer-amount')).toHaveAttribute('data-tone', 'due', { timeout: 20_000 });
  await expect(customer.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });

  expect(await orangeThings(page, '[data-testid="customers-split"]'), 'one orange thing: New order').toBe(1);
  const addButton = split.getByRole('button', { name: 'Add customer' });
  await expect(addButton).toBeVisible();
  expect(isOrange(await addButton.evaluate((el) => getComputedStyle(el).backgroundColor)), 'Add is not orange').toBe(false);

  // Layout checks for the frame-capture list in the report.
  const layout = await page.evaluate(() => {
    const top = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().top ?? -1;
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="customer-order"]')).slice(0, 4);
    return {
      pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      titleTop: Math.round(top('.cx-otitle')),
      searchTop: Math.round(top('.cx-split__detail .cx-search')),
      cardHeights: cards.map((c) => Math.round(c.getBoundingClientRect().height)),
      // Fix 89: right-aligned in their column (justify-self: end), so the right edges line up.
      amtRights: cards.map((c) => Math.round(c.querySelector('.cx-order__amt')?.getBoundingClientRect().right ?? -1)),
      actionTops: Array.from(document.querySelectorAll('.cx-split__detail .cx-actions__btn')).map((b) => Math.round(b.getBoundingClientRect().top)),
    };
  });
  console.log('fix-74-4 layout', JSON.stringify(layout));
  expect.soft(layout.pageScroll, 'the page itself does not scroll').toBeLessThanOrEqual(1);
  expect.soft(Math.abs(layout.titleTop - layout.searchTop), '"Orders" and the search on one line').toBeLessThan(20);
  expect.soft(new Set(layout.actionTops).size, 'the action buttons on one line').toBe(1);
  expect.soft(new Set(layout.amtRights).size, 'amounts in the same column').toBe(1);
  await page.screenshot({ path: `${SHOTS}/customers-pc.png` });

  // Another customer: the list stays (same search), the highlight moves.
  const firstUrl = page.url();
  await rows.nth(1).click();
  await expect(page).not.toHaveURL(firstUrl);
  await expect(page).toHaveURL(/cq=a/);
  await expect(search).toHaveValue('a');
  await expect(rows.first().locator('a.cx-row')).not.toHaveAttribute('aria-current', 'true');
  await expect(rows.nth(1).locator('a.cx-row')).toHaveAttribute('aria-current', 'true');
  await expect(customer.getByTestId('customer-stats')).toBeVisible({ timeout: 20_000 });
  const secondUrl = page.url();

  // Profile, then its Back: the split returns with that customer open.
  await customer.getByTestId('customer-profile-button').click();
  await expect(page.getByTestId('customer-profile-page')).toBeVisible({ timeout: 20_000 });
  await expect(split).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to customer' }).click();
  await expect(page).toHaveURL(secondUrl);
  await expect(split).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
  await expect(split.locator('a.cx-row[aria-current="true"]')).toHaveCount(1, { timeout: 20_000 });

  // Dark mode with the theme button at the top of the list.
  await split.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(customer.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/customers-pc-dark.png` });
});

test('phone 390: the list and the customer page are full pages as before; Add is grey; dark Receive is soft', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, '/admin?tab=customers', 390);
  const rows = page.getByTestId('customer-row');
  await expect(rows.first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-amount').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customers-split')).toHaveCount(0);
  const addButton = page.getByRole('button', { name: 'Add customer' });
  expect(isOrange(await addButton.evaluate((el) => getComputedStyle(el).backgroundColor)), 'Add is not orange').toBe(false);
  await page.screenshot({ path: `${SHOTS}/list-phone.png` });

  await rows.first().click();
  await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/admin\/customers\//);
  await expect(page.getByTestId('customers-split')).toHaveCount(0);
  await expect(page.getByTestId('customers-detail-empty')).toHaveCount(0);
  await expect(page.getByTestId('customer-stats')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back to customers' })).toBeVisible();

  await open(page, new URL(page.url()).pathname, 390, 'dark');
  await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-receive')).toHaveCSS('background-color', 'rgb(43, 43, 49)');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/customer-phone-dark.png` });

  // The profile: soft chips in dark, and the space above PHONE NUMBERS.
  await page.getByTestId('customer-open-profile').click();
  await expect(page.getByTestId('customer-profile-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('customer-numbers')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/profile-phone-dark.png` });
});
