import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';

/**
 * Fix 101 Part 3: the ৳ sign comes from a tiny self-hosted font ('Naeems
 * Taka', public/fonts/), so a price page no longer downloads the whole Noto
 * Sans Bengali font; a page with real Bengali text still does. Screens at
 * 390 px in light and dark go to reports/fix-101-screens/<FIX101_TAG>-*.png
 * (FIX101_TAG=before was run on the build before the change).
 */
const TAG = process.env.FIX101_TAG ?? 'after';
const SHOTS = 'reports/fix-101-screens';
const WIDTH = 390;

let admin: TestSession;
test.beforeAll(async () => {
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

/** Font faces the page actually downloaded, as "family weight". */
async function loadedFaces(page: Page): Promise<string[]> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(() =>
    Array.from(document.fonts)
      .filter((face) => face.status === 'loaded')
      .map((face) => `${face.family.replace(/["']/g, '')} ${face.weight}`)
  );
}

/** Puts the first visible ৳ in the middle of the screen and saves the screen. */
async function shootTaka(page: Page, name: string): Promise<void> {
  const sign = page.getByText('৳', { exact: false }).locator('visible=true').first();
  await expect(sign).toBeVisible({ timeout: 30_000 });
  await sign.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${TAG}-${name}.png` });
  await sign.screenshot({ path: `${SHOTS}/${TAG}-${name}-zoom.png` });
}

/** Ids of four in-stock products (one small read). */
async function realProductIds(): Promise<string[]> {
  const res = await select<{ id: string }[]>(
    admin.accessToken,
    'products_view?select=id&is_active=eq.true&stock_status=neq.out_of_stock&order=name&limit=4'
  );
  return (res.data ?? []).map((row) => row.id);
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: WIDTH, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
}

for (const theme of ['light', 'dark'] as const) {
  test(`৳ on every price screen at 390 px (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await setTheme(page, theme);

    await page.goto('/shop');
    await page.waitForSelector('.product-card');
    await shootTaka(page, `card-${theme}`);

    const addButton = page.getByRole('button', { name: /^Add .* to cart$/ }).first();
    const productName = ((await addButton.getAttribute('aria-label')) ?? '').replace(/^Add /, '').replace(/ to cart$/, '');
    await addButton.click();

    await page.locator('.product-card').first().locator('a').first().click();
    await expect(page).toHaveURL(/\/product\//);
    await shootTaka(page, `product-${theme}`);

    await page.goto('/cart');
    await expect(page.getByText(productName, { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    await shootTaka(page, `cart-${theme}`);

    await page.goto('/checkout/delivery');
    await shootTaka(page, `checkout-${theme}`);

    // No campaign is live today: a made-up one (display only, nothing saved)
    // on four real products shows the campaign page's prices.
    const productIds = await realProductIds();
    await page.route(/\/rest\/v1\/rpc\/live_campaigns(\?|$)/, async (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'f101-campaign',
            name: 'Winter F101',
            slug: 'winter-f101',
            style: 'plain',
            discount_mode: 'percent',
            percent: 20,
            starts_at: new Date(Date.now() - 3600_000).toISOString(),
            ends_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
            items: productIds.map((id, i) => ({ product_id: id, variant_id: null, campaign_price: null, sort_order: i * 100 })),
          },
        ]),
      })
    );
    await page.goto('/campaign/winter-f101');
    await page.waitForSelector('.product-card');
    await shootTaka(page, `campaign-${theme}`);
    await page.unroute(/\/rest\/v1\/rpc\/live_campaigns(\?|$)/);

    await useSessionInPage(page, admin);
    await page.route(/\/functions\/v1\/steadfast/, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false}' })
    );
    await page.goto('/admin/orders/new');
    await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
    await page.getByLabel('Search products').fill(productName);
    await page.getByTestId('manual-product-result').filter({ hasText: productName }).first().click();
    // At phone width the total sits in the bar at the bottom.
    const bar = page.getByTestId('f96-bar');
    await expect(bar).toContainText('৳');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${TAG}-admin-new-order-${theme}.png` });
    await bar.screenshot({ path: `${SHOTS}/${TAG}-admin-new-order-${theme}-zoom.png` });
    // Leave no New order draft behind for the next test.
    await page.evaluate((k) => localStorage.removeItem(k), `naeems.newOrderDraft.${admin.userId}`);
  });
}

test('a price page takes ৳ from the tiny font, never Noto Sans Bengali; Bengali text still loads it', async ({ page }) => {
  const fontFiles: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (request.resourceType() === 'font' || /\.woff2(\?|$)/.test(url)) fontFiles.push(url);
  });
  await page.goto('/shop');
  await page.waitForSelector('.product-card__price');
  await expect(page.locator('.product-card__price').first()).toContainText('৳');
  const priceFaces = await loadedFaces(page);
  test.info().annotations.push({ type: 'price page fonts', description: `${priceFaces.join(', ')} | files: ${fontFiles.length}` });
  if (TAG === 'after') {
    expect(priceFaces.some((f) => f.startsWith('Noto Sans Bengali'))).toBe(false);
    expect(priceFaces.some((f) => f.startsWith('Naeems Taka'))).toBe(true);
    expect(fontFiles.some((u) => u.includes('/fonts/naeems-taka-'))).toBe(true);
  }

  // Real Bengali words on the screen still bring the full Bengali font.
  const before = fontFiles.length;
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'বাংলাদেশে অস্ট্রেলিয়ান স্কিনকেয়ার';
    p.style.fontFamily = 'var(--font-sans)';
    document.querySelector('main, #root')?.prepend(p);
  });
  await expect.poll(async () => (await loadedFaces(page)).some((f) => f.startsWith('Noto Sans Bengali'))).toBe(true);
  test.info().annotations.push({ type: 'Bengali text', description: `new font files: ${fontFiles.slice(before).length}` });
});
