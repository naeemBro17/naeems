import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Fix 160: Admin → Products shows units sold without stock as a minus stock
// number ("−3 pcs" and "3 sold without stock" under it). Display only.
// NOTHING IS SAVED: every insert / update / delete is blocked (a call fails
// the test), and the two reads behind the minus (stock_shortfalls and
// inventory_pack_units) are answered by the test, never by the live shop.

const SHOTS = 'reports/fix-160-frames';
const MINUS = '−';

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

interface OwedRow {
  product_id: string;
  variant_id: string | null;
  units: number;
}

interface Stub {
  owed: OwedRow[];
  owedReads: number;
}

/** Blocks writes and answers the owed-units reads with `stub.owed`. */
async function prepare(page: Page, stub: Stub): Promise<void> {
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"blocked by the test"}' });
  });
  await page.route(/\/rest\/v1\/stock_shortfalls\b/, (route: Route) => {
    stub.owedReads += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub.owed) });
  });
  await page.route(/\/rest\/v1\/rpc\/inventory_pack_units\b/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(stub.owed.map((o) => ({ product_id: o.product_id, variant_id: o.variant_id, stock_unit: 'pcs', pack_size: 1 }))),
    })
  );
  await useSessionInPage(page, admin);
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
}

interface ListedProduct {
  id: string;
  name: string;
  stock_quantity: number | null;
}

/** Records the product list and which products have options, as the page reads them. */
function watchProducts(page: Page): { products: ListedProduct[]; withOptions: Set<string> } {
  const seen = { products: [] as ListedProduct[], withOptions: new Set<string>() };
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (response.request().method() !== 'GET' || response.status() !== 200) return;
    if (path.endsWith('/rest/v1/products_view')) {
      void response.json().then(
        (rows: ListedProduct[]) => seen.products.push(...rows),
        () => undefined
      );
    } else if (path.endsWith('/rest/v1/product_variants_view')) {
      void response.json().then(
        (rows: { product_id: string }[]) => rows.forEach((r) => seen.withOptions.add(r.product_id)),
        () => undefined
      );
    }
  });
  return seen;
}

test('Products list: no owed units means no change, and the owed read happens once', async ({ page }) => {
  const stub: Stub = { owed: [], owedReads: 0 };
  await page.setViewportSize({ width: 390, height: 844 });
  await prepare(page, stub);
  await page.goto('/admin?tab=products');
  await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => stub.owedReads).toBe(1);
  await expect(page.getByTestId('owed-stock')).toHaveCount(0);
  await expect(page.getByText('sold without stock')).toHaveCount(0);
  // No loop, no polling: still one read a while later.
  await page.waitForTimeout(1500);
  expect(stub.owedReads).toBe(1);
});

for (const theme of ['light', 'dark'] as const) {
  test(`Products list at 390 px shows -3 with the small line (${theme})`, async ({ page }) => {
    const stub: Stub = { owed: [], owedReads: 0 };
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, theme);
    const seen = watchProducts(page);
    await prepare(page, stub);
    await page.goto('/admin?tab=products');
    await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => seen.products.length).toBeGreaterThan(0);
    // The longest name of a product counted at 0 with no options: the
    // hardest row for the layout.
    const candidates = seen.products.filter((p) => p.stock_quantity === 0 && !seen.withOptions.has(p.id));
    expect(candidates.length, 'a product at 0 stock with no options').toBeGreaterThan(0);
    const target = candidates.sort((a, b) => b.name.length - a.name.length)[0];
    stub.owed = [{ product_id: target.id, variant_id: null, units: 3 }];

    await page.goto(`/admin?tab=products&pq=${encodeURIComponent(target.name)}`);
    const row = page.getByTestId('product-row').filter({ has: page.getByRole('link', { name: `Edit ${target.name}` }) });
    await expect(row).toBeVisible({ timeout: 60_000 });
    const owed = row.getByTestId('owed-stock').filter({ visible: true });
    await expect(owed).toHaveCount(1);
    await expect(owed).toContainText(`${MINUS}3 pcs`);
    await expect(owed).toContainText('3 sold without stock');
    // The minus is not "Out of stock" red: near-black number, grey line.
    const colors = await owed.evaluate((el) => {
      const net = el.querySelector('.adm-owed__net');
      const note = el.querySelector('.adm-owed__note');
      return { net: net ? getComputedStyle(net).color : '', note: note ? getComputedStyle(note).color : '' };
    });
    expect(colors.net).not.toBe(colors.note);

    // Stays inside its row and the page never scrolls sideways.
    const rowBox = await row.boundingBox();
    const owedBox = await owed.boundingBox();
    expect(rowBox && owedBox).toBeTruthy();
    if (rowBox && owedBox) {
      expect(owedBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(owedBox.x + owedBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
      expect(owedBox.y + owedBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/products-owed-390-${theme}.png` });

    // A normal list (no search) with the same stub: only that one row changes.
    await page.goto('/admin?tab=products&pstock=out');
    await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('owed-stock').filter({ visible: true })).toHaveCount(1);
    await page.screenshot({ path: `${SHOTS}/products-out-filter-390-${theme}.png` });
  });
}

test('Inventory → Compare stock and the Edit product Stock card show the minus too (390 px, light and dark)', async ({ page }) => {
  const stub: Stub = { owed: [], owedReads: 0 };
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = watchProducts(page);
  await prepare(page, stub);
  await page.goto('/admin?tab=products');
  await expect(page.getByTestId('product-row').first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => seen.products.length).toBeGreaterThan(0);
  const target = seen.products.filter((p) => p.stock_quantity === 0 && !seen.withOptions.has(p.id)).sort((a, b) => b.name.length - a.name.length)[0];
  expect(target, 'a product at 0 stock with no options').toBeTruthy();
  stub.owed = [{ product_id: target.id, variant_id: null, units: 3 }];

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await page.emulateMedia({ colorScheme: theme });

    await page.goto('/admin?tab=inventory&inv=compare');
    await page.getByRole('button', { name: /^All/ }).click();
    const item = page.locator('.inv-item').filter({ has: page.getByTestId('owed-stock') });
    await expect(item).toHaveCount(1, { timeout: 60_000 });
    await expect(item.getByTestId('owed-stock')).toHaveText(`${MINUS}3`);
    await expect(item).toContainText('3 sold without stock');
    await item.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/compare-owed-390-${theme}.png` });

    await page.goto(`/admin/products/${encodeURIComponent(target.id)}/edit`);
    const card = page.getByTestId('pf-lots-stock');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('owed-stock')).toContainText(`${MINUS}3`);
    await expect(card).toContainText('3 sold without stock');
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/edit-card-owed-390-${theme}.png` });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
