import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Fix 157: Products → Stock sheet. The sheet reads the live stock once
// (inventory_stock_units) and makes a PDF in the browser. NOTHING IS SAVED:
// every insert / update / delete to the shop's tables is blocked (a call
// fails the test). The downloaded PDF is only read here, never saved to the
// report folder (it holds real stock numbers).

const SHOTS = 'reports/fix-157-frames';

let admin: TestSession;
const realWrites: string[] = [];

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
});

async function blockWrites(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
}

async function open(page: Page, width: number, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 1000 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await blockWrites(page);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=products');
  // The first load in a fresh browser reads the whole product list live.
  await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 60_000 });
}

async function noSideScroll(page: Page, width: number): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `no sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
}

/** Opens the sheet from the header (a button on a computer, the ⋮ menu on a phone). */
async function openStockSheet(page: Page, width: number, theme: string): Promise<void> {
  if (width < 600) {
    await page.getByRole('button', { name: 'More actions for Products' }).click();
    const item = page.getByRole('menuitem', { name: 'Stock sheet' });
    await expect(item).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/products-header-${width}-${theme}.png` });
    await item.click();
  } else {
    const button = page.getByRole('button', { name: 'Stock sheet', exact: true });
    await expect(button).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/products-header-${width}-${theme}.png` });
    await button.click();
  }
  await expect(page.getByTestId('stock-sheet')).toBeVisible();
}

const totalsOf = async (page: Page): Promise<string> => (await page.getByTestId('stock-sheet-totals').textContent()) ?? '';

for (const width of [390, 1680] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`Products → Stock sheet: totals, A to Z / Category / Brand, the 0 switch, Download PDF (${width}px, ${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      let stockReads = 0;
      page.on('request', (req) => {
        if (req.url().includes('/rest/v1/rpc/inventory_stock_units')) stockReads += 1;
      });
      await open(page, width, theme);
      await openStockSheet(page, width, theme);

      const totals = page.getByTestId('stock-sheet-totals');
      await expect(totals).toHaveText(/^(\d+ items? · \d+ in stock|Nothing is in stock right now\.)$/, { timeout: 30_000 });
      const first = await totalsOf(page);
      await page.screenshot({ path: `${SHOTS}/stock-sheet-${width}-${theme}.png` });
      await noSideScroll(page, width);

      // Each order keeps the same total.
      for (const label of ['Category', 'Brand', 'A to Z']) {
        const choice = page.getByRole('radio', { name: label });
        await choice.click();
        await expect(choice).toHaveAttribute('aria-checked', 'true');
        expect(await totalsOf(page)).toBe(first);
      }

      // The 0 switch only adds items (never fewer), and back again.
      const zero = page.getByRole('switch', { name: 'Also list items with 0 in stock' });
      await zero.click();
      await expect(zero).toHaveAttribute('aria-checked', 'true');
      const withZero = await totalsOf(page);
      const count = (t: string) => Number(/^(\d+) item/.exec(t)?.[1] ?? 0);
      expect(count(withZero)).toBeGreaterThanOrEqual(count(first));
      if (width === 390) await page.screenshot({ path: `${SHOTS}/stock-sheet-zero-on-${width}-${theme}.png` });
      await zero.click();
      await expect(totals).toHaveText(first);
      expect(stockReads, 'the stock is read once').toBe(1);

      if (!first.startsWith('Nothing')) {
        await page.getByRole('radio', { name: 'Category' }).click();
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('stock-sheet-download').click()]);
        expect(download.suggestedFilename()).toMatch(/^Stock sheet \d{1,2} [A-Z][a-z]{2} \d{4}\.pdf$/);
        const path = await download.path();
        const bytes = readFileSync(path);
        expect(bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');
        await expect(page.getByTestId('stock-sheet-download')).toBeEnabled();
      }

      // The back button closes the sheet and stays on Products.
      await page.goBack();
      await expect(page.getByTestId('stock-sheet')).toBeHidden();
      await expect(page.getByTestId('product-row').first()).toBeVisible();
    });
  }
}
