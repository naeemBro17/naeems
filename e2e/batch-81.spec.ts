import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_EMAIL, E2E_PASSWORD } from './helpers/env';
import { signInAsTestCustomer } from './helpers/auth';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Batch 81: campaign bundles, part 2 (customers can buy a bundle).
//
// The database side (the split price, promo code and advance discount skip
// bundles, free delivery, the limits, the refusals, stock and lots, cancel)
// is tested in e2e/sql/batch-81.sql: one transaction, always rolled back.
//
// The screens use a MADE-UP campaign, MADE-UP products and MADE-UP bundles
// that exist only inside the test browser (the product list is answered with
// them added; live_campaigns, live_campaign_bundles and place_order are
// answered in the browser). Nothing about this batch is written to Supabase.
// The photos are Storage links that ./fixtures answers with a tiny
// placeholder (no real file is downloaded).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_EMAIL || !E2E_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-81-screens';
const NAME = '12.12 Sale B81';
const SLUG = '12-12-sale-b81';
const CAMPAIGN_ID = 'b81-campaign';
const PHONE = { width: 360, height: 780 };

interface Fake {
  id: string;
  name: string;
  retail: number;
  offer: number | null;
  stock: number;
}
const A: Fake = { id: randomUUID(), name: 'B81 Shampoo', retail: 1800, offer: null, stock: 40 };
const B: Fake = { id: randomUUID(), name: 'B81 Conditioner', retail: 1800, offer: null, stock: 40 };
const C: Fake = { id: randomUUID(), name: 'B81 Hair Mask', retail: 1800, offer: null, stock: 40 };
const L: Fake = { id: randomUUID(), name: 'B81 Loose Lotion', retail: 900, offer: null, stock: 40 };

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}

async function mockRpc(page: Page, fn: string, reply: (args: Record<string, unknown>) => unknown): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  await page.route(new RegExp(`/rest/v1/rpc/${fn}(\\?|$)`), async (route: Route) => {
    const args = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push(args);
    await route.fulfill(json(reply(args)));
  });
  return calls;
}

function fakePhoto(f: Fake): string {
  return `https://b81test.supabase.co/storage/v1/object/public/product-images/card/${f.id}.webp`;
}

/** The shop's product reads, with the made-up products added. `stock`
 *  overrides a product's stock (sold out tests). */
async function withFakeProducts(page: Page, stock: Record<string, number> = {}): Promise<void> {
  await page.route(/\/rest\/v1\/products_view(\?|$)/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return route.fulfill({ response, json: body });
    const template = (body[0] ?? {}) as Record<string, unknown>;
    const idFilter = new URL(route.request().url()).searchParams.get('id');
    const rows = [A, B, C, L]
      .filter((f) => !idFilter || idFilter.includes(f.id))
      .map((f) => {
        const row: Record<string, unknown> = { ...template };
        for (const key of Object.keys(row)) {
          if (/image|video|photo/i.test(key)) row[key] = Array.isArray(row[key]) ? [] : null;
        }
        const left = stock[f.id] ?? f.stock;
        return {
          ...row,
          id: f.id,
          sku: `B81-${f.id.slice(0, 6)}`,
          slug: `b81-${f.id.slice(0, 8)}`,
          name: f.name,
          retail_price: f.retail,
          offer_price: f.offer,
          image_urls: [fakePhoto(f)],
          image_urls_thumb: [fakePhoto(f)],
          is_active: true,
          stock_status: left > 0 ? 'in_stock' : 'out_of_stock',
          stock_quantity: left,
          keep_selling: false,
          brand_id: null,
          is_featured: false,
        };
      });
    await route.fulfill({ response, json: [...rows, ...body] });
  });
}

/** Own prices: 1,499 each; the loose lotion is not in the sale. */
function campaignJson() {
  return {
    id: CAMPAIGN_ID,
    name: NAME,
    slug: SLUG,
    style: 'plain',
    discount_mode: 'own_price',
    percent: null,
    starts_at: new Date(Date.now() - 3600_000).toISOString(),
    ends_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
    button_label: null,
    free_delivery_from: null,
    items: [
      { product_id: A.id, variant_id: null, campaign_price: 1499, sort_order: 0 },
      { product_id: B.id, variant_id: null, campaign_price: 1499, sort_order: 100 },
      { product_id: C.id, variant_id: null, campaign_price: 1499, sort_order: 200 },
    ],
  };
}

const item = (f: Fake) => ({ product_id: f.id, variant_id: null, quantity: 1 });
/** 3 x 1,499 = 4,497 separately; the bundle 4,199 saves 298. */
const HAIR = { id: 'b81-hair', campaign_id: CAMPAIGN_ID, name: 'Hair Care Bundle', bundle_price: 4199, is_live: true, items: [item(A), item(B), item(C)] };
/** Still switched off (the admin's preview only). */
const DRAFT = { id: 'b81-draft', campaign_id: CAMPAIGN_ID, name: 'Draft Duo', bundle_price: 2800, is_live: false, items: [item(A), item(B)] };

/** What "Add bundle" puts in the cart for HAIR. */
function hairInCart(quantity = 1) {
  return {
    bundleId: HAIR.id,
    campaignId: CAMPAIGN_ID,
    name: HAIR.name,
    quantity,
    priceAtAdd: 4199,
    separateAtAdd: 4497,
    lines: [A, B, C].map((f) => ({ productId: f.id, variantId: null, name: f.name, label: null })),
  };
}

async function seedCart(page: Page, bundles: unknown[], loose: { id: string; qty: number; price: number }[] = []): Promise<void> {
  await page.addInitScript(
    ([b, l]) => {
      if (window.sessionStorage.getItem('b81-seeded')) return;
      window.sessionStorage.setItem('b81-seeded', '1');
      window.localStorage.setItem('nph_cart_bundles', JSON.stringify(b));
      window.localStorage.setItem(
        'nph_cart',
        JSON.stringify(l.map((x) => ({ productId: x.id, variantId: null, variantLabel: null, quantity: x.qty, priceAtAdd: x.price })))
      );
    },
    [bundles, loose] as const
  );
}

async function setAddress(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.sessionStorage.setItem(
      'nph_checkout_state',
      JSON.stringify({
        zoneId: 'inside_dhaka',
        address: { fullName: 'E2E B81', phone: '01712345678', division: 'Dhaka', district: 'Dhaka', thana: 'Gulshan', fullAddress: 'B81 test road' },
        promo: null,
        lastOrder: null,
      })
    );
  });
}

async function setTheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, scheme);
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
}

/** Orange-filled elements (shop #ff7a45). */
async function orangeIn(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const scope = document.querySelector(sel);
    if (!scope) return -1;
    const orange = ['rgb(255, 122, 69)', 'rgb(242, 89, 42)'];
    return [scope, ...scope.querySelectorAll('*')].filter((el) => {
      const s = getComputedStyle(el);
      return orange.includes(s.backgroundColor) || orange.includes(s.color);
    }).length;
  }, selector);
}

/** A finger resting on `selector` and dragged up: the page scrolls. */
async function fingerScrolls(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} not on screen`);
  const x = box.x + box.width / 2;
  const y = Math.min(box.y + box.height / 2, (page.viewportSize()?.height ?? PHONE.height) - 120);
  const before = await page.evaluate(() => window.scrollY);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 20 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => window.scrollY);
  expect(after, `the page scrolls with a finger on ${selector}`).toBeGreaterThan(before);
}

/* ------------------------------------------------------------- database */

test('database: split price, promo and advance skip bundles, limits, refusals, stock and lots (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null || !E2E_ADMIN_EMAIL, 'The Supabase command line or the admin account is missing.');
  // The migration runs first in the same transaction (safe to run more than
  // once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-081-batch81-bundle-checkout.sql', 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/batch-81.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(39);
});

/* ------------------------------------------------------------- campaign page */

test('campaign page: Add bundle (neutral), only on a bundle customers can buy; one bundle card in the cart', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  await mockRpc(page, 'live_campaign_bundles', () => [HAIR, DRAFT]);
  await page.goto(`/campaign/${SLUG}`);
  const cards = page.getByTestId('bundle-card');
  await expect(cards).toHaveCount(2, { timeout: 20_000 });
  const hair = cards.nth(0);
  const draft = cards.nth(1);
  await expect(hair.getByTestId('bundle-add')).toHaveText('Add bundle');
  await expect(draft.getByTestId('bundle-add')).toHaveCount(0);
  await expect(hair.locator('.cmpb__admin')).toHaveCount(0);
  expect(await orangeIn(page, '[data-testid="bundle-add"]'), 'Add bundle is neutral').toBe(0);
  await noSideScroll(page);
  await hair.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/01-campaign-add-bundle-light.png` });
  await setTheme(page, 'dark');
  await page.screenshot({ path: `${SHOTS}/02-campaign-add-bundle-dark.png` });
  await setTheme(page, 'light');
  await fingerScrolls(page, '[data-testid="bundle-card"]');

  await hair.getByTestId('bundle-add').click();
  await expect(page.locator('.toast-container')).toContainText('Bundle added to cart');
  const saved = JSON.parse((await page.evaluate(() => localStorage.getItem('nph_cart_bundles'))) ?? '[]') as ReturnType<typeof hairInCart>[];
  expect(saved).toEqual([hairInCart(1)]);
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('nph_cart'))) ?? '[]')).toEqual([]);
  // Same bundle again: one card, quantity 2. The badge counts 3 products each.
  await hair.getByTestId('bundle-add').click();
  await expect.poll(async () => JSON.parse((await page.evaluate(() => localStorage.getItem('nph_cart_bundles'))) ?? '[]')[0]?.quantity).toBe(2);
  // Order limit 4 per product (the shop's default): 2 more fit, then the
  // product card's own limit words.
  await hair.getByTestId('bundle-add').click();
  await hair.getByTestId('bundle-add').click();
  await hair.getByTestId('bundle-add').click();
  await expect(page.locator('.toast-container')).toContainText(/Limit \d+ per order/);
  await expect.poll(async () => JSON.parse((await page.evaluate(() => localStorage.getItem('nph_cart_bundles'))) ?? '[]')[0]?.quantity).toBeLessThanOrEqual(4);
});

/* ------------------------------------------------------------- cart */

test('cart: one bundle card, quantity, remove and undo; light and dark at 360 px', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  await mockRpc(page, 'live_campaign_bundles', () => [HAIR]);
  await seedCart(page, [hairInCart(1)]);
  await page.goto('/cart');
  const card = page.getByTestId('cart-bundle');
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  await expect(card.locator('.cartb__name')).toHaveText('Hair Care Bundle');
  await expect(card.locator('.cartb__list li')).toHaveText([A.name, B.name, C.name]);
  await expect(card.getByTestId('cart-bundle-total')).toHaveText('৳4,199');
  await expect(card.getByTestId('cart-bundle-save')).toHaveText('You save ৳298');
  await expect(card.getByTestId('cart-sale-tag')).toContainText(`${NAME} · ends in`);
  await expect(page.getByTestId('cart-line')).toHaveCount(0);
  await expect(page.getByTestId('cart-count')).toHaveText('3 items');
  await expect(page.getByTestId('cart-subtotal')).toHaveText('৳ 4,199');
  // Price near-black (white in dark mode), never orange.
  expect(await orangeIn(page, '[data-testid="cart-bundle"]')).toBe(0);
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/03-cart-bundle-light.png` });
  await setTheme(page, 'dark');
  await page.screenshot({ path: `${SHOTS}/04-cart-bundle-dark.png` });
  expect(await orangeIn(page, '[data-testid="cart-bundle"]')).toBe(0);
  await setTheme(page, 'light');

  await card.getByTestId('cart-bundle-plus').click();
  await expect(card.getByTestId('cart-bundle-qty')).toHaveText('2');
  await expect(card.getByTestId('cart-bundle-total')).toHaveText('৳8,398');
  await expect(card.getByTestId('cart-bundle-save')).toHaveText('You save ৳596');
  await expect(page.getByTestId('cart-count')).toHaveText('6 items');
  await card.getByTestId('cart-bundle-minus').click();
  await expect(card.getByTestId('cart-bundle-qty')).toHaveText('1');

  await card.getByTestId('cart-bundle-remove').click();
  await expect(page.getByTestId('cart-bundle')).toHaveCount(0);
  await expect(page.getByText('Your cart is empty')).toBeVisible();
  await page.getByTestId('undo-button').click();
  await expect(page.getByTestId('cart-bundle')).toHaveCount(1);
  await expect(page.getByTestId('cart-bundle-qty')).toHaveText('1');
});

test('cart: a bundle plus loose items; the vertical scroll still works', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  await mockRpc(page, 'live_campaign_bundles', () => [HAIR]);
  await seedCart(page, [hairInCart(1)], [
    { id: L.id, qty: 2, price: 900 },
    { id: A.id, qty: 1, price: 1499 },
  ]);
  await page.goto('/cart');
  await expect(page.getByTestId('cart-bundle')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('cart-line')).toHaveCount(2);
  await expect(page.getByTestId('cart-count')).toHaveText('6 items');
  await expect(page.getByTestId('cart-subtotal')).toHaveText('৳ 7,498');
  // Loose Shampoo x1 + 1 in the bundle: + on the bundle stops at the limit
  // counted together (4 per product): 3 bundles at most.
  const card = page.getByTestId('cart-bundle');
  await card.getByTestId('cart-bundle-plus').click();
  await card.getByTestId('cart-bundle-plus').click();
  await expect(card.getByTestId('cart-bundle-qty')).toHaveText('3');
  await expect(card.getByTestId('cart-bundle-plus')).toBeDisabled();
  await card.getByTestId('cart-bundle-minus').click();
  await card.getByTestId('cart-bundle-minus').click();
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/05-cart-bundle-and-loose-light.png`, fullPage: true });
  await setTheme(page, 'dark');
  await page.screenshot({ path: `${SHOTS}/06-cart-bundle-and-loose-dark.png`, fullPage: true });
  await setTheme(page, 'light');
  // A shorter phone screen, so the cart is taller than the screen.
  await page.setViewportSize({ width: 360, height: 560 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await fingerScrolls(page, '[data-testid="cart-bundle"]');
});

test('cart: a product of the bundle sold out: the problem text, and no checkout until it is removed', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page, { [C.id]: 0 });
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  await mockRpc(page, 'live_campaign_bundles', () => [HAIR]);
  await seedCart(page, [hairInCart(1)], [{ id: L.id, qty: 1, price: 900 }]);
  await page.goto('/cart');
  const card = page.getByTestId('cart-bundle');
  await expect(card.getByTestId('cart-bundle-problem')).toHaveText('Sold out. Remove this bundle to continue.', { timeout: 20_000 });
  await expect(card.getByTestId('cart-bundle-plus')).toBeDisabled();
  await expect(page.getByTestId('cart-line')).toHaveCount(1);
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/07-cart-bundle-sold-out-light.png` });
  await setTheme(page, 'dark');
  await page.screenshot({ path: `${SHOTS}/08-cart-bundle-sold-out-dark.png` });
  await setTheme(page, 'light');
  await page.getByRole('button', { name: /^Checkout/ }).click();
  await expect(page).toHaveURL(/\/cart$/);
  await card.getByTestId('cart-bundle-remove').click();
  await expect(page.getByTestId('cart-bundle')).toHaveCount(0);
  await expect(page.getByTestId('cart-line')).toHaveCount(1);
});

test('cart with no bundle looks and behaves as before', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  const bundleCalls = await mockRpc(page, 'live_campaign_bundles', () => [HAIR]);
  await seedCart(page, [], [{ id: L.id, qty: 2, price: 900 }]);
  await page.goto('/cart');
  await expect(page.getByTestId('cart-line')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('cart-bundles')).toHaveCount(0);
  await expect(page.getByTestId('cart-count')).toHaveText('2 items');
  await expect(page.getByTestId('cart-subtotal')).toHaveText('৳ 1,800');
  await expect(page.getByTestId('cart-qty')).toHaveText('2');
  await page.getByTestId('cart-minus').click();
  await expect(page.getByTestId('cart-qty')).toHaveText('1');
  expect(await page.evaluate(() => localStorage.getItem('nph_cart_bundles'))).toBeNull();
  expect(bundleCalls, 'no bundle check without a bundle').toHaveLength(0);
});

/* ------------------------------------------------------------- order summary */

test('order summary: the bundle row, the coupon note only with a bundle, and the order sends {bundle_id, quantity} with no price', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signInAsTestCustomer(page);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  const checks = await mockRpc(page, 'live_campaign_bundles', () => [HAIR]);
  await seedCart(page, [hairInCart(1)], [{ id: L.id, qty: 1, price: 900 }]);
  await setAddress(page);
  await page.goto('/checkout/summary');
  const row = page.getByTestId('summary-bundle');
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await expect(row.locator('.b81-sum__n')).toHaveText('Hair Care Bundle');
  await expect(row.locator('.b81-sum__list')).toHaveText(`${A.name}, ${B.name}, ${C.name}`);
  await expect(row.locator('.b67-it__p')).toHaveText('৳ 4,199');
  await expect(page.getByTestId('promo-bundle-note')).toHaveText("Coupons can't be used on bundles.");
  await expect(page.getByTestId('summary-subtotal')).toHaveText('৳ 5,099');
  await noSideScroll(page);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/09-summary-light.png`, fullPage: true });
  await setTheme(page, 'dark');
  await page.screenshot({ path: `${SHOTS}/10-summary-dark.png`, fullPage: true });
  await setTheme(page, 'light');

  const placed = await mockRpc(page, 'place_order', () => [
    { order_id: randomUUID(), order_number: 'B81-0001', total: 5099 + 70, discount: 0, advance_discount: 0, store_wallet: 0 },
  ]);
  const before = checks.length;
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page).toHaveURL(/\/checkout\/success/, { timeout: 20_000 });
  expect(checks.length, 'the bundles were checked again before placing').toBe(before + 1);
  expect(placed).toHaveLength(1);
  expect(placed[0].p_items).toEqual([
    { product_id: L.id, variant_id: null, quantity: 1 },
    { bundle_id: HAIR.id, quantity: 1 },
  ]);
  expect(JSON.stringify(placed[0].p_items)).not.toMatch(/price/);
  await expect(page.getByText('4 items')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('nph_cart_bundles'))).toBeNull();
});

test('order summary: no bundle, no coupon note; a bundle that ended stops the order with the sale-ended message', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signInAsTestCustomer(page);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  let live: unknown[] = [HAIR];
  await mockRpc(page, 'live_campaign_bundles', () => live);
  const placed = await mockRpc(page, 'place_order', () => []);
  await seedCart(page, [], [{ id: L.id, qty: 1, price: 900 }]);
  await setAddress(page);
  await page.goto('/checkout/summary');
  await expect(page.getByTestId('summary-item')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('promo-bundle-note')).toHaveCount(0);

  await page.evaluate((b) => {
    window.localStorage.setItem('nph_cart_bundles', JSON.stringify([b]));
  }, hairInCart(1));
  await page.reload();
  await expect(page.getByTestId('summary-bundle')).toHaveCount(1, { timeout: 20_000 });
  live = [];
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByText('Prices changed because a sale ended. Please check your total.')).toBeVisible();
  await expect(page.getByTestId('summary-bundle-problem')).toHaveText('This bundle is no longer available. Remove it to continue.');
  expect(placed, 'nothing was ordered').toHaveLength(0);
  await page.screenshot({ path: `${SHOTS}/11-summary-bundle-ended-light.png`, fullPage: true });
});
