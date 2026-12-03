import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, SUPABASE_ANON_KEY, SUPABASE_URL } from './helpers/env';
import { passwordSession, select, useSessionInPage } from './helpers/api';
import { shopReadCounts, useLiveShopReads } from './helpers/shopReadCache';

// Fix 73.1: less Supabase egress. (1) The tests' shop-read cache: a reload
// is answered from memory, a test's own route still wins, any write forgets,
// a test can opt out. (2) The slim product list: the product page shows the
// photo, name and price at once and fills in its long text without empty
// headings; Edit product waits for the full row; the CSV export still has
// the full description. Read only: nothing is saved.

const SHOTS = 'reports/fix-73-1-screens';

interface TextProduct {
  id: string;
  slug: string;
  name: string;
  description: string;
}

let product: TextProduct;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  const rows = await select<TextProduct[]>(
    null,
    'products_view?select=id,slug,name,description&is_active=eq.true&description=not.is.null&image_urls=not.eq.%7B%7D&order=created_at.asc&limit=20'
  );
  const found = (rows.data ?? []).find((p) => p.description.replace(/<[^>]+>/g, '').trim().length > 40);
  expect(found, 'an active product with a description and a photo').toBeTruthy();
  product = found!;
});

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

/** A REST read straight from the page (anonymous). */
function readFromPage(page: Page, path: string): Promise<unknown> {
  return page.evaluate(
    async ({ url, key }) => {
      const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
      return res.json();
    },
    { url: `${SUPABASE_URL}/rest/v1/${path}`, key: SUPABASE_ANON_KEY }
  );
}

/** Holds back the reads matching `test` until release() (context level, so
 *  the offline helper's own requests are held too). */
async function holdReads(page: Page, matches: (url: string) => boolean): Promise<() => void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.context().route(
    (url) => matches(url.toString()),
    async (route: Route) => {
      await gate;
      await route.fallback();
    }
  );
  return release;
}

const isTextRead = (url: string) => /\/rest\/v1\/products_view\?/.test(url) && /select=id(%2C|,)description/.test(url);
const isFullRowRead = (id: string) => (url: string) =>
  /\/rest\/v1\/products_view\?/.test(url) && /select=\*/.test(url) && url.includes(`id=eq.${id}`);

test.describe('the tests\' shop-read cache', () => {
  test('a reload reads the shop data from memory; the test\'s own route wins; a write forgets; opt-out reads live', async ({ page, browser }) => {
    test.setTimeout(90_000);
    await page.goto('/shop');
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForLoadState('networkidle');
    const first = shopReadCounts();
    expect(first.live).toBeGreaterThan(0);

    // Same file, same visitor: the reload is answered from memory.
    await page.reload();
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 });
    await page.waitForLoadState('networkidle');
    const second = shopReadCounts();
    expect(second.cached).toBeGreaterThan(first.cached);
    expect(second.live).toBe(first.live);

    // A test's own route runs first: it sees the read, and when it answers
    // itself the cache never replaces its answer.
    let seen = 0;
    await page.route(/\/rest\/v1\/products_view\?/, (route) => {
      seen += 1;
      return route.fallback();
    });
    await page.route(/\/rest\/v1\/categories\?select=id&limit=1/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '[{"id":"own-answer"}]' })
    );
    expect(await readFromPage(page, 'categories?select=id&limit=1')).toEqual([{ id: 'own-answer' }]);
    expect(await readFromPage(page, 'categories?select=id&limit=1')).toEqual([{ id: 'own-answer' }]);
    await page.reload();
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 });
    expect(seen).toBeGreaterThan(0);
    expect(shopReadCounts().cached).toBeGreaterThan(second.cached);

    // Any write or rpc call forgets everything kept.
    expect(shopReadCounts().kept).toBeGreaterThan(0);
    await page.evaluate(
      async ({ url, key }) => {
        await fetch(url, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
      },
      { url: `${SUPABASE_URL}/rest/v1/rpc/e2e_fix_73_1_no_such_function`, key: SUPABASE_ANON_KEY }
    );
    await expect.poll(() => shopReadCounts().kept).toBe(0);

    // A page that opted out reads live and keeps nothing.
    const other = await browser.newPage();
    useLiveShopReads(other);
    const before = shopReadCounts();
    await other.goto('/shop');
    await expect(other.locator('.product-card').first()).toBeVisible({ timeout: 20_000 });
    await other.waitForLoadState('networkidle');
    const after = shopReadCounts();
    expect(after.cached).toBe(before.cached);
    expect(after.live).toBe(before.live);
    expect(after.kept).toBe(0);
    await other.close();
  });
});

test.describe('the slim product list', () => {
  test.use({ serviceWorkers: 'block' });

  test('product page: photo, name and price at once; the long text fills in later, never as empty headings', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/shop');
    await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 20_000 });
    const release = await holdReads(page, isTextRead);
    // In-app, as a tap on a card does: the row comes from the shared list.
    await page.evaluate((to) => {
      window.history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/product/${product.slug}`);

    await expect(page.locator('h1.product-detail__name')).toHaveText(product.name, { timeout: 15_000 });
    await expect(page.locator('.product-detail__price').first()).toBeVisible();
    await expect(page.getByTestId('pdp-buy').or(page.getByTestId('pdp-buy-out')).first()).toBeVisible();
    // The text is on its way: no section, no empty heading, no "no description".
    await page.waitForTimeout(400);
    await expect(page.getByTestId('pdp-texts')).toHaveCount(0);
    await expect(page.getByText('About this product')).toHaveCount(0);
    await expect(page.getByText(/no description/i)).toHaveCount(0);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: `${SHOTS}/pdp-text-loading-375-${theme}.png`, fullPage: true });
    }
    await setTheme(page, 'light');

    release();
    await expect(page.getByTestId('pdp-texts')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('About this product')).toBeVisible();
    await expect(page.getByTestId('pdp-about')).not.toBeEmpty();
    // Search engines get the description too, once it is here.
    await expect
      .poll(async () => {
        const ld = await page.locator('#product-json-ld').textContent();
        return ((JSON.parse(ld ?? '{}') as { description?: string }).description ?? '').length;
      })
      .toBeGreaterThan(20);
    // The text block fades in (opacity only), never appears empty first.
    const fade = await page.getByTestId('pdp-texts').evaluate((el) => getComputedStyle(el).animationName);
    expect(fade).toBe('pdp-texts-in');
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${SHOTS}/pdp-text-filled-375-${theme}.png`, fullPage: true });
    }
  });

  test('admin Edit product waits for the full row (spinner), then shows the saved text; CSV export has the full description', async ({ page }) => {
    test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 375, height: 812 });
    await useSessionInPage(page, await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD));
    const release = await holdReads(page, isFullRowRead(product.id));
    await page.goto(`/admin/products/${product.id}/edit`);
    const spinner = page.getByTestId('product-page').getByRole('status', { name: 'Loading' });
    await expect(spinner).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('rt-editor-pf-description')).toHaveCount(0);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: `${SHOTS}/edit-product-loading-375-${theme}.png` });
    }
    await setTheme(page, 'light');
    release();
    const plain = product.description.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').trim().split(/\s+/).slice(0, 4).join(' ');
    await expect(page.getByTestId('rt-editor-pf-description').locator('.rt-editor__content')).toContainText(plain, { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Save changes' }).first()).toBeVisible({ timeout: 15_000 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: `${SHOTS}/edit-product-loaded-375-${theme}.png` });
    }
    await setTheme(page, 'light');

    // CSV export: the shared list has no long text, the file still does.
    await page.goto('/admin?tab=import-export');
    // The export button exports the loaded list: wait until it is here.
    await page.waitForLoadState('networkidle');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export All Products' }).click();
    const csv = readFileSync(await (await download).path(), 'utf8');
    const piece = product.description.slice(0, 60).split(/["\r\n]/)[0];
    expect(piece.length).toBeGreaterThan(10);
    expect(csv).toContain(piece);
  });
});
