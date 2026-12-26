import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Fix 151: the cream light theme and the warm charcoal dark theme. The page
// behind the shop Home and an admin page is neither pure white nor pure
// black, and neither page scrolls sideways. Read-only: nothing is saved.

const PURE = ['rgb(255, 255, 255)', 'rgb(0, 0, 0)'];
const EXPECTED = { light: 'rgb(243, 237, 223)', dark: 'rgb(26, 25, 23)' };

let admin: TestSession | null = null;

test.beforeAll(async () => {
  if (E2E_ADMIN_EMAIL && E2E_ADMIN_PASSWORD) admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

async function open(page: Page, path: string, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
  await page.goto(path);
}

async function expectThemedPage(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(PURE).not.toContain(bg);
  expect(bg).toBe(EXPECTED[theme]);
  const sideScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideScroll).toBeLessThanOrEqual(0);
}

for (const theme of ['light', 'dark'] as const) {
  test(`shop Home: cream / warm charcoal page, no side scroll (390px, ${theme})`, async ({ page }) => {
    await open(page, '/', theme);
    await expect(page.getByTestId('home-theme')).toBeVisible({ timeout: 20_000 });
    await expectThemedPage(page, theme);
  });

  test(`admin Orders: cream / warm charcoal page, no side scroll (390px, ${theme})`, async ({ page }) => {
    test.skip(!admin, 'Needs the admin test account in .env.e2e.');
    await useSessionInPage(page, admin as TestSession);
    await open(page, '/admin?tab=orders', theme);
    const shell = page.locator('.adm').first();
    await expect(shell).toBeVisible({ timeout: 30_000 });
    await expectThemedPage(page, theme);
    const adminBg = await shell.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(adminBg).toBe(EXPECTED[theme]);
  });
}
