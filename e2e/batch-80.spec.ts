import { mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Batch 80: campaign bundles, part 1 (the admin builds them, the campaign
// page shows them; buying comes in Batch 81).
//
// The database rules (who may read and save, at least 2 products, only the
// campaign's products, customers see only bundles switched on) are tested in
// e2e/sql/batch-80.sql: one transaction, always rolled back.
//
// The screens use a MADE-UP campaign, MADE-UP products and MADE-UP bundles
// that exist only inside the test browser: the product list is answered with
// them added, and live_campaigns, live_campaign_bundles, admin_campaigns,
// admin_campaign_bundles and both saves are answered in the browser. Nothing
// about this batch is written to Supabase. The photos are Storage links that
// ./fixtures answers with a tiny placeholder (no real file is downloaded).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-80-screens';
const NAME = '12.12 Sale B80';
const SLUG = '12-12-sale-b80';
const CAMPAIGN_ID = 'b80-campaign';
const PHONE = { width: 360, height: 780 };

interface Fake {
  id: string;
  name: string;
  retail: number;
  offer: number | null;
  stock: number;
}
const A: Fake = { id: randomUUID(), name: "B80 L'Oreal Shampoo", retail: 1800, offer: 1600, stock: 40 };
const B: Fake = { id: randomUUID(), name: "B80 L'Oreal Conditioner", retail: 1800, offer: 1600, stock: 40 };
const C: Fake = { id: randomUUID(), name: "B80 L'Oreal Hair Mask", retail: 1800, offer: 1600, stock: 40 };
const D: Fake = { id: randomUUID(), name: 'B80 Night Serum', retail: 1500, offer: null, stock: 0 };
const FAKES = [A, B, C, D];

let admin: TestSession;

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}

async function mockRpc(page: Page, fn: string, reply: (args: Record<string, unknown>) => unknown, status = 200): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  await page.route(new RegExp(`/rest/v1/rpc/${fn}(\\?|$)`), async (route: Route) => {
    const args = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push(args);
    await route.fulfill(json(reply(args), status));
  });
  return calls;
}

/** A Storage link ./fixtures answers with a tiny placeholder picture. */
function fakePhoto(f: Fake): string {
  return `https://b80test.supabase.co/storage/v1/object/public/product-images/card/${f.id}.webp`;
}

/** The shop's product reads, with the made-up products added. */
async function withFakeProducts(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/products_view(\?|$)/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return route.fulfill({ response, json: body });
    const template = (body[0] ?? {}) as Record<string, unknown>;
    const idFilter = new URL(route.request().url()).searchParams.get('id');
    const rows = FAKES.filter((f) => !idFilter || idFilter.includes(f.id)).map((f) => {
      const row: Record<string, unknown> = { ...template };
      for (const key of Object.keys(row)) {
        if (/image|video|photo/i.test(key)) row[key] = Array.isArray(row[key]) ? [] : null;
      }
      return {
        ...row,
        id: f.id,
        sku: `B80-${f.id.slice(0, 6)}`,
        slug: `b80-${f.id.slice(0, 8)}`,
        name: f.name,
        retail_price: f.retail,
        offer_price: f.offer,
        image_urls: [fakePhoto(f)],
        image_urls_thumb: [fakePhoto(f)],
        is_active: true,
        stock_status: f.stock > 0 ? 'in_stock' : 'out_of_stock',
        stock_quantity: f.stock,
        keep_selling: false,
        brand_id: null,
        is_featured: false,
      };
    });
    await route.fulfill({ response, json: [...rows, ...body] });
  });
}

/** Own prices: 1,499 each (the serum 1,299). */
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
      { product_id: D.id, variant_id: null, campaign_price: 1299, sort_order: 300 },
    ],
  };
}

function adminList() {
  return [{ ...campaignJson(), is_enabled: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), orders: 0, sold: 0, given_off: 0 }];
}

const item = (f: Fake) => ({ product_id: f.id, variant_id: null, quantity: 1 });
/** 3 x 1,499 = 4,497 separately; the bundle 4,199 saves 298. */
const HAIR = { id: 'b80-hair', campaign_id: CAMPAIGN_ID, name: 'Hair Care Bundle', bundle_price: 4199, is_live: false, items: [item(A), item(B), item(C)] };
/** The serum is out of stock, so the whole bundle is. */
const NIGHT = { id: 'b80-night', campaign_id: CAMPAIGN_ID, name: 'Night Duo', bundle_price: 2600, is_live: false, items: [item(A), item(D)] };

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

/** Orange-filled elements (shop #ff7a45, admin --adm-or). */
async function orangeCount(page: Page, root = 'body'): Promise<number> {
  return page.evaluate((sel) => {
    const scope = document.querySelector(sel);
    if (!scope) return -1;
    const orange = ['rgb(255, 122, 69)', 'rgb(242, 89, 42)'];
    return [...scope.querySelectorAll('*')].filter((el) => {
      const bg = getComputedStyle(el).backgroundColor;
      const r = el.getBoundingClientRect();
      return orange.includes(bg) && r.width > 0 && r.height > 0;
    }).length;
  }, root);
}

async function cdpDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const y = from.y + ((to.y - from.y) * i) / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/* ------------------------------------------------------------- database */

test('database: bundle tables, who may read and save, the rules (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // The migration runs first in the same transaction (safe to run more than
  // once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-080-batch80-campaign-bundles.sql', 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/batch-80.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});

/* ------------------------------------------------------------- campaign page */

test('campaign page at 360 px: bundle cards above the grid, the Bundles chip, the out-of-stock bundle', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  await mockRpc(page, 'live_campaign_bundles', () => [HAIR, NIGHT, { ...HAIR, id: 'b80-other', campaign_id: 'another-campaign', name: 'Other campaign bundle' }]);
  await page.goto(`/campaign/${SLUG}`);
  const cards = page.getByTestId('bundle-card');
  await expect(cards).toHaveCount(2, { timeout: 20_000 });

  const hair = cards.nth(0);
  await expect(hair.locator('.cmpb__name')).toHaveText('Hair Care Bundle');
  await expect(hair.locator('.cmpb__tag')).toHaveText('Bundle, 3 products');
  await expect(hair.locator('.cmpb__sub')).toHaveText(`${A.name}, ${B.name}, ${C.name}`);
  await expect(hair.locator('.cmpb__price')).toHaveText('৳4,199');
  await expect(hair.locator('.cmpb__was')).toHaveText('৳4,497');
  await expect(hair.locator('.cmpb__save')).toHaveText('Save ৳298');
  await expect(hair.locator('.cmpb__stock')).toHaveText('In Stock');
  await expect(hair.locator('.cmpb__unavail')).toHaveCount(0);
  await expect(hair.locator('.cmpb__admin')).toHaveText('Only you can see this bundle.');
  await expect(hair.locator('.cmpb__im img')).toHaveCount(3);
  await expect(hair).not.toHaveClass(/cmpb--out/);

  const night = cards.nth(1);
  await expect(night).toHaveClass(/cmpb--out/);
  await expect(night.locator('.cmpb__stock')).toHaveText('Out of stock');
  await expect(night.locator('.cmpb__unavail')).toHaveText('Unavailable');
  await expect(night.locator('.cmpb__save')).toHaveText('Save ৳198');
  expect(await night.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.4');
  // Prices are near-black (white in dark mode), never orange.
  expect(await hair.locator('.cmpb__price').evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(255, 122, 69)');

  // Full width (spans both grid columns), the struck price and Save on one
  // line, nothing wider than the card.
  const grid = await page.locator('.cmp-page__grid .product-grid').boundingBox();
  const box = await hair.boundingBox();
  if (!grid || !box) throw new Error('no grid or card');
  // Fix 85: the Bundle deals section has 16 px each side. Fix 172: the
  // product cards got the same 16 px side margin, so the card lines up
  // exactly with the product grid.
  expect(Math.abs(box.width - grid.width), 'the card is as wide as its section').toBeLessThanOrEqual(1);
  expect(Math.abs(box.x - grid.x)).toBeLessThanOrEqual(1);
  const line = await hair.locator('.cmpb__line').boundingBox();
  const was = await hair.locator('.cmpb__was').boundingBox();
  const save = await hair.locator('.cmpb__save').boundingBox();
  if (!line || !was || !save) throw new Error('no price line');
  expect(line.height, 'one line').toBeLessThan(26);
  expect(Math.abs(was.y + was.height / 2 - (save.y + save.height / 2))).toBeLessThanOrEqual(2);
  const overflowing = await hair.evaluate((el) => [...el.querySelectorAll('*')].filter((c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflow === 'visible').length);
  expect(overflowing).toBe(0);
  // Fix 85: the bundles come after the product grid.
  const bundlesTop = await page.getByTestId('campaign-bundles').evaluate((el) => el.getBoundingClientRect().top);
  expect(bundlesTop).toBeGreaterThanOrEqual(grid.y + grid.height - 1);

  await noSideScroll(page);
  expect(await orangeCount(page, '[data-testid="campaign-bundles"]'), 'no orange on the bundle cards').toBe(0);
  // Fix 85: the one orange element on the page is the "Bundle deals" chip.
  const hotChip = page.getByTestId('campaign-chip-bundles');
  expect(await hotChip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 122, 69)');
  expect(await orangeCount(page, '.cmp-page'), 'one orange on the campaign page: Bundle deals').toBe(1);
  for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, scheme);
    await page.getByTestId('campaign-chips').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/campaign-bundles-360-${scheme}.png` });
    await night.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/campaign-bundle-out-360-${scheme}.png` });
    expect(await orangeCount(page, '.cmp-page'), `one orange: Bundle deals (${scheme})`).toBe(1);
  }
  await setTheme(page, 'light');

  // Fix 85: one row. All, Bundle deals (only because there are bundles),
  // Biggest discount, the categories, A to Z last.
  const row = page.getByTestId('campaign-chips').locator('button');
  await expect(row.nth(0)).toHaveText('All');
  await expect(row.nth(1)).toHaveText('Bundle deals');
  await expect(row.nth(2)).toHaveText('Biggest discount');
  await expect(row.last()).toHaveText('A to Z');
  const chips = page.getByTestId('campaign-chips').getByRole('tab');
  await expect(chips.nth(0)).toHaveText('All');
  await expect(chips.nth(1)).toHaveText('Bundle deals');
  await page.getByTestId('campaign-chip-bundles').click();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('.cmp-page__grid .product-grid')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/campaign-chip-bundles-360-light.png` });
  await chips.nth(0).click();
  await expect(cards).toHaveCount(2);
  await expect(page.locator('.cmp-page__grid .product-card')).toHaveCount(4);
});

test('campaign page with no bundles (or a failed call) looks exactly as before', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson()]);
  const calls = await mockRpc(page, 'live_campaign_bundles', () => ({ message: 'function does not exist' }), 404);
  await page.goto(`/campaign/${SLUG}`);
  await expect(page.locator('.cmp-page__grid .product-card')).toHaveCount(4, { timeout: 20_000 });
  await expect.poll(() => calls.length).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('campaign-bundles')).toHaveCount(0);
  await expect(page.getByTestId('campaign-chip-bundles')).toHaveCount(0);
  // No gap: the grid is the first thing in the page's main area (Fix 85:
  // inside the Products section, with no heading when there are no bundles).
  const first = await page.locator('.cmp-page__grid').evaluate((el) => el.firstElementChild?.firstElementChild?.className ?? '');
  expect(first).toContain('product-grid');
  await expect(page.locator('.cmp-page__grid .f85-heading')).toHaveCount(0);
  await noSideScroll(page);
  await page.screenshot({ path: `${SHOTS}/campaign-no-bundles-360-light.png` });

  // An empty answer: the same.
  await page.unroute(/\/rest\/v1\/rpc\/live_campaign_bundles(\?|$)/);
  await mockRpc(page, 'live_campaign_bundles', () => []);
  await page.reload();
  await expect(page.locator('.cmp-page__grid .product-card')).toHaveCount(4, { timeout: 20_000 });
  await expect(page.getByTestId('campaign-bundles')).toHaveCount(0);
  await expect(page.getByTestId('campaign-chip-bundles')).toHaveCount(0);
});

/* ------------------------------------------------------------- admin editor */

test('admin editor at 360 px: Bundles box loads, checks, saves with the campaign', async ({ page }) => {
  test.setTimeout(150_000);
  admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.setViewportSize(PHONE);
  await useSessionInPage(page, admin);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => []);
  await mockRpc(page, 'admin_campaigns', () => adminList());
  await mockRpc(page, 'admin_campaign_bundles', () => [HAIR]);
  const savedCampaign = await mockRpc(page, 'admin_save_campaign', () => CAMPAIGN_ID);
  const savedBundles = await mockRpc(page, 'admin_save_campaign_bundles', () => null);

  await page.goto(`/admin/campaigns/${CAMPAIGN_ID}/edit`);
  await expect(page.getByTestId('campaign-name')).toHaveValue(NAME, { timeout: 20_000 });
  const box = page.getByTestId('campaign-bundles');
  await expect(box).toContainText('Group campaign products into one bundle with an extra discount. Customers buy the whole bundle together.');
  const bundles = box.getByTestId('campaign-bundle');
  await expect(bundles).toHaveCount(1);
  const hair = bundles.nth(0);
  await expect(hair.getByTestId('bundle-name')).toHaveValue('Hair Care Bundle');
  await expect(hair.getByTestId('bundle-item')).toHaveCount(3);
  await expect(hair.getByTestId('bundle-item').nth(0)).toContainText(A.name);
  await expect(hair.getByTestId('bundle-item').nth(0)).toContainText('৳1,499');
  await expect(hair.getByTestId('bundle-price')).toHaveValue('4199');
  await expect(hair.getByTestId('bundle-sum')).toHaveText('Bought separately ৳4,497. Customer saves ৳298.');

  // Too dear: the danger line.
  await hair.getByTestId('bundle-price').fill('4600');
  await expect(hair.getByTestId('bundle-sum')).toHaveText('Bundle price must be lower than ৳4,497.');
  await expect(hair.getByTestId('bundle-sum')).toHaveClass(/b80-sum--bad/);
  await hair.getByTestId('bundle-price').fill('4199');

  // A second bundle: the chooser lists only the campaign's products.
  await box.getByTestId('bundle-add').click();
  await expect(bundles).toHaveCount(2);
  const duo = bundles.nth(1);
  await expect(duo.getByTestId('bundle-picker')).toBeVisible();
  await expect(duo.getByTestId('bundle-pick')).toHaveCount(4);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/admin-bundles-picker-360-light.png`, fullPage: true });

  // Save with an unfinished bundle: blocked, the message under it.
  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  await expect(duo.getByTestId('bundle-error')).toHaveText('Give the bundle a name.');
  expect(savedCampaign).toHaveLength(0);
  await duo.getByTestId('bundle-name').fill('Shampoo + Mask');
  await expect(duo.getByTestId('bundle-error')).toHaveText('A bundle needs at least 2 products.');
  await duo.getByTestId('bundle-pick').filter({ hasText: A.name }).click();
  await duo.getByTestId('bundle-add-product').click();
  // The same product cannot go in twice.
  await expect(duo.getByTestId('bundle-pick').filter({ hasText: A.name })).toBeDisabled();
  await duo.getByTestId('bundle-pick').filter({ hasText: C.name }).click();
  await expect(duo.getByTestId('bundle-item')).toHaveCount(2);
  await expect(duo.getByTestId('bundle-error')).toHaveText('Type the bundle price.');
  await duo.getByTestId('bundle-price').fill('2998');
  await expect(duo.getByTestId('bundle-error')).toHaveText('Bundle price must be lower than ৳2,998.');
  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  expect(savedCampaign).toHaveLength(0);
  await duo.getByTestId('bundle-price').fill('2799');
  await expect(duo.getByTestId('bundle-error')).toHaveCount(0);
  await expect(duo.getByTestId('bundle-sum')).toHaveText('Bought separately ৳2,998. Customer saves ৳199.');

  // A finger resting on the Bundles box still scrolls the page.
  await page.evaluate(() => window.scrollTo(0, 0));
  await hair.getByTestId('bundle-name').scrollIntoViewIfNeeded();
  const nameBox = await hair.locator('.cmpa-label').first().boundingBox();
  if (!nameBox) throw new Error('no bundle label');
  const y0 = await page.evaluate(() => window.scrollY);
  const startY = Math.round(Math.min(nameBox.y + 8, PHONE.height - 160));
  await cdpDrag(page, { x: Math.round(nameBox.x + 30), y: startY }, { x: Math.round(nameBox.x + 30), y: Math.max(40, startY - 300) });
  await page.waitForTimeout(300);
  const y1 = await page.evaluate(() => window.scrollY);
  expect(y1, 'the page scrolled under the finger').toBeGreaterThan(y0 + 40);

  await noSideScroll(page);
  expect(await orangeCount(page, '[data-testid="campaign-bundles"]'), 'no orange in the Bundles box').toBe(0);
  for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, scheme);
    await page.screenshot({ path: `${SHOTS}/admin-bundles-360-${scheme}.png`, fullPage: true });
  }
  await setTheme(page, 'light');
  // Save stays reachable on the phone.
  await expect(page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true })).toBeVisible();

  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  await expect.poll(() => savedBundles.length).toBe(1);
  expect(savedCampaign).toHaveLength(1);
  expect(savedBundles[0].p_campaign_id).toBe(CAMPAIGN_ID);
  expect(savedBundles[0].p_bundles).toEqual([
    // Batch 81: a saved bundle sends its id back (it keeps it); a new one
    // sends its list key, which never matches a saved bundle.
    { id: HAIR.id, name: 'Hair Care Bundle', bundle_price: 4199, is_live: false, items: [item(A), item(B), item(C)] },
    { id: expect.stringMatching(/^bundle-/), name: 'Shampoo + Mask', bundle_price: 2799, is_live: false, items: [item(A), item(C)] },
  ]);
  // Fix 83: Save stays on the page.
  await expect(page.locator('.toast-container')).toContainText('Campaign saved');
  await expect(page).toHaveURL(new RegExp(`/admin/campaigns/${CAMPAIGN_ID}/edit$`));
  await expect(page.getByTestId('campaign-name')).toHaveValue(NAME);
});

test('admin editor: a product leaving the campaign leaves its bundle, with a note', async ({ page }) => {
  test.setTimeout(90_000);
  admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.setViewportSize(PHONE);
  await useSessionInPage(page, admin);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => []);
  await mockRpc(page, 'admin_campaigns', () => adminList());
  await mockRpc(page, 'admin_campaign_bundles', () => [HAIR, { ...HAIR, is_live: true, id: 'b80-live', name: 'Already live', bundle_price: 2800, items: [item(A), item(B)] }]);
  await mockRpc(page, 'admin_save_campaign', () => CAMPAIGN_ID);
  const savedBundles = await mockRpc(page, 'admin_save_campaign_bundles', () => null);
  await page.goto(`/admin/campaigns/${CAMPAIGN_ID}/edit`);
  const hair = page.getByTestId('campaign-bundle').nth(0);
  await expect(hair.getByTestId('bundle-item')).toHaveCount(3, { timeout: 20_000 });
  await page.getByTestId('campaign-items').getByRole('button', { name: `Remove ${C.name}`, exact: true }).click();
  await expect(hair.getByTestId('bundle-item')).toHaveCount(2);
  await expect(hair.getByTestId('bundle-note')).toHaveText('A product was removed from this campaign, so it was taken out of this bundle.');
  await expect(page.getByTestId('campaign-bundle').nth(1).getByTestId('bundle-note')).toHaveCount(0);
  await hair.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/admin-bundle-note-360-light.png` });
  await hair.getByTestId('bundle-price').fill('2900');
  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  await expect.poll(() => savedBundles.length).toBe(1);
  // is_live goes back exactly as it came (the editor has no switch yet).
  expect((savedBundles[0].p_bundles as { is_live: boolean }[]).map((b) => b.is_live)).toEqual([false, true]);
});

test('admin editor: a new campaign with fewer than 2 products has no bundle form; no SQL yet shows a note', async ({ page }) => {
  test.setTimeout(90_000);
  admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.setViewportSize(PHONE);
  await useSessionInPage(page, admin);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => []);
  await mockRpc(page, 'admin_campaigns', () => adminList());
  await mockRpc(page, 'admin_campaign_bundles', () => []);
  const savedCampaign = await mockRpc(page, 'admin_save_campaign', () => 'b80-new');
  const savedBundles = await mockRpc(page, 'admin_save_campaign_bundles', () => null);
  await page.goto('/admin/campaigns/new');
  const box = page.getByTestId('campaign-bundles');
  await expect(box.getByTestId('campaign-bundles-few')).toHaveText('Add at least 2 products above to make a bundle.', { timeout: 20_000 });
  await expect(box.getByTestId('bundle-add')).toHaveCount(0);
  await page.getByTestId('campaign-name').fill('New B80');
  await page.getByTestId('campaign-percent').fill('10');
  await page.getByTestId('campaign-add').click();
  await page.getByTestId('campaign-search').fill('B80 Night');
  await page.getByTestId('manual-product-result').first().click();
  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  await expect.poll(() => savedCampaign.length).toBe(1);
  // No bundles before or after: the bundle save is not even called.
  // Fix 83: a new campaign, once saved, opens its own edit page.
  await expect(page.locator('.toast-container')).toContainText('Campaign saved');
  await expect(page).toHaveURL(/\/admin\/campaigns\/b80-new\/edit$/);
  expect(savedBundles).toHaveLength(0);

  // Before Naeem runs the Batch 80 SQL: a note instead of the form.
  await page.unroute(/\/rest\/v1\/rpc\/admin_campaign_bundles(\?|$)/);
  await mockRpc(page, 'admin_campaign_bundles', () => ({ message: 'Could not find the function' }), 404);
  await page.goto(`/admin/campaigns/${CAMPAIGN_ID}/edit`);
  await expect(page.getByTestId('campaign-bundles-missing')).toHaveText('Run the Batch 80 SQL in Supabase first, or bundles cannot be saved.', { timeout: 20_000 });
});

/* ------------------------------------------------------------- Fix 83 */

const FIX83_SHOTS = 'reports/fix-83-screens';

/** Answers both bundle calls like the database would: a new bundle (its
 *  list key "bundle-…") gets a new id; a saved one keeps its id. */
async function fakeBundleStore(page: Page, start: Record<string, unknown>[]) {
  let store = start;
  let next = 0;
  const reads = await mockRpc(page, 'admin_campaign_bundles', (args) => store.filter((b) => b.campaign_id === args.p_campaign_id));
  const saves = await mockRpc(page, 'admin_save_campaign_bundles', (args) => {
    const campaignId = args.p_campaign_id as string;
    const sent = args.p_bundles as Record<string, unknown>[];
    store = [
      ...store.filter((b) => b.campaign_id !== campaignId),
      ...sent.map((b) => {
        const id = String(b.id).startsWith('bundle-') ? `b83-bundle-${(next += 1)}` : String(b.id);
        return { ...b, id, campaign_id: campaignId };
      }),
    ];
    return null;
  });
  return { reads, saves, rows: () => store };
}

test('Fix 83: Save stays on the page and a second Save keeps the bundles (same ids, no copies)', async ({ page }) => {
  test.setTimeout(120_000);
  admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.setViewportSize({ width: 1440, height: 900 });
  await useSessionInPage(page, admin);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => []);
  await mockRpc(page, 'admin_campaigns', () => adminList());
  const savedCampaign = await mockRpc(page, 'admin_save_campaign', () => CAMPAIGN_ID);
  const store = await fakeBundleStore(page, [HAIR]);

  await page.goto(`/admin/campaigns/${CAMPAIGN_ID}/edit`);
  const bundles = page.getByTestId('campaign-bundle');
  await expect(bundles).toHaveCount(1, { timeout: 20_000 });
  // Fix 83.1: the round + sits in the list, right after the last bundle.
  const add = page.locator('.b80-list > li:last-child').getByTestId('bundle-add');
  await expect(add).toBeVisible();
  await add.click();
  await expect(bundles).toHaveCount(2);
  const duo = bundles.nth(1);
  await expect(duo).toBeInViewport();
  await duo.getByTestId('bundle-name').fill('Shampoo + Mask');
  await duo.getByTestId('bundle-pick').filter({ hasText: A.name }).click();
  await duo.getByTestId('bundle-add-product').click();
  await duo.getByTestId('bundle-pick').filter({ hasText: C.name }).click();
  await duo.getByTestId('bundle-price').fill('2799');

  const save = page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true });
  await save.click();
  await expect.poll(() => store.saves.length).toBe(1);
  await expect(page.locator('.toast-container')).toContainText('Campaign saved');
  await expect(page).toHaveURL(new RegExp(`/admin/campaigns/${CAMPAIGN_ID}/edit$`));
  // The bundles are read again, so each carries its saved id.
  await expect.poll(() => store.reads.length).toBe(2);
  await expect(bundles).toHaveCount(2);
  await expect(bundles.nth(1).getByTestId('bundle-name')).toHaveValue('Shampoo + Mask');
  const idsAfterFirst = store.rows().map((b) => b.id);
  expect(idsAfterFirst).toEqual(['b80-hair', 'b83-bundle-1']);

  await save.click();
  await expect.poll(() => store.saves.length).toBe(2);
  expect(savedCampaign).toHaveLength(2);
  expect((store.saves[1].p_bundles as { id: string }[]).map((b) => b.id)).toEqual(idsAfterFirst);
  expect(store.rows().map((b) => b.id)).toEqual(idsAfterFirst);
  await expect(page).toHaveURL(new RegExp(`/admin/campaigns/${CAMPAIGN_ID}/edit$`));

  // Nothing unsaved after Save: Back goes straight to the list, no "Discard changes?".
  await expect.poll(() => store.reads.length).toBe(3);
  await page.getByRole('button', { name: 'Back to campaigns' }).first().click();
  await expect(page).toHaveURL(/\/admin\?tab=campaigns$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Fix 83: a new campaign, once saved, opens its edit page; a refresh shows what was saved', async ({ page }) => {
  test.setTimeout(120_000);
  admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await page.setViewportSize(PHONE);
  await useSessionInPage(page, admin);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => []);
  const list: Record<string, unknown>[] = adminList();
  await mockRpc(page, 'admin_campaigns', () => list);
  const savedCampaign = await mockRpc(page, 'admin_save_campaign', (args) => {
    const p = args.p as Record<string, unknown>;
    const stamp = new Date().toISOString();
    list.push({ ...campaignJson(), ...p, id: 'b83-new', slug: 'new-b83', is_enabled: true, created_at: stamp, updated_at: stamp, orders: 0, sold: 0, given_off: 0 });
    return 'b83-new';
  });
  const store = await fakeBundleStore(page, []);

  await page.goto('/admin/campaigns/new');
  await page.getByTestId('campaign-name').fill('New B83', { timeout: 20_000 });
  await page.getByTestId('campaign-percent').fill('10');
  for (const f of [A, C]) {
    await page.getByTestId('campaign-add').click();
    await page.getByTestId('campaign-search').fill(f.name);
    await page.getByTestId('manual-product-result').filter({ hasText: f.name }).first().click();
  }
  await expect.poll(() => page.getByTestId('campaign-item-name').allTextContents()).toEqual([C.name, A.name]);
  await page.getByTestId('bundle-add').click();
  const duo = page.getByTestId('campaign-bundle').nth(0);
  await duo.getByTestId('bundle-name').fill('Shampoo + Mask');
  await duo.getByTestId('bundle-pick').filter({ hasText: A.name }).click();
  await duo.getByTestId('bundle-add-product').click();
  await duo.getByTestId('bundle-pick').filter({ hasText: C.name }).click();
  await duo.getByTestId('bundle-price').fill('3000');

  await page.getByRole('button', { name: 'Save campaign' }).filter({ visible: true }).click();
  await expect.poll(() => store.saves.length).toBe(1);
  expect(savedCampaign).toHaveLength(1);
  expect(store.saves[0].p_campaign_id).toBe('b83-new');
  await expect(page).toHaveURL(/\/admin\/campaigns\/b83-new\/edit$/);
  await expect(page.getByTestId('campaign-name')).toHaveValue('New B83', { timeout: 20_000 });

  await page.reload();
  await expect(page).toHaveURL(/\/admin\/campaigns\/b83-new\/edit$/);
  await expect(page.getByTestId('campaign-name')).toHaveValue('New B83', { timeout: 20_000 });
  await expect(page.getByTestId('campaign-percent')).toHaveValue('10');
  await expect.poll(() => page.getByTestId('campaign-item-name').allTextContents()).toEqual([C.name, A.name]);
  const saved = page.getByTestId('campaign-bundle');
  await expect(saved).toHaveCount(1);
  await expect(saved.nth(0).getByTestId('bundle-name')).toHaveValue('Shampoo + Mask');
  await expect(saved.nth(0).getByTestId('bundle-price')).toHaveValue('3000');
  await expect(saved.nth(0).getByTestId('bundle-item')).toHaveCount(2);
});

for (const size of [
  { label: '1920', width: 1920, height: 1080 },
  { label: '1366', width: 1366, height: 768 },
  { label: '360', width: 360, height: 780 },
]) {
  test(`Fix 83: editor layout at ${size.label} px (screens)`, async ({ page }) => {
    test.setTimeout(90_000);
    admin ??= await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
    mkdirSync(FIX83_SHOTS, { recursive: true });
    await page.setViewportSize({ width: size.width, height: size.height });
    await useSessionInPage(page, admin);
    await withFakeProducts(page);
    await mockRpc(page, 'live_campaigns', () => []);
    await mockRpc(page, 'admin_campaigns', () => adminList());
    await mockRpc(page, 'admin_campaign_bundles', () => [HAIR, NIGHT, { ...NIGHT, id: 'b83-third', name: 'Conditioner + Mask Duo', items: [item(B), item(C)] }]);
    await page.goto(`/admin/campaigns/${CAMPAIGN_ID}/edit`);
    await expect(page.getByTestId('campaign-bundle')).toHaveCount(3, { timeout: 20_000 });
    await expect(page.getByTestId('campaign-item')).toHaveCount(4);
    await noSideScroll(page);
    // Fix 83.1: the round + is in the list, right after the last bundle (nothing in the header).
    await expect(page.locator('.b80-list > li:last-child').getByTestId('bundle-add')).toBeVisible();
    await expect(page.getByTestId('campaign-bundles').locator('.cmpa-box__head').getByTestId('bundle-add')).toHaveCount(0);
    const lastCard = await page.getByTestId('campaign-bundle').last().boundingBox();
    const cell = await page.locator('.b80-add-cell').boundingBox();
    const plus = await page.getByTestId('bundle-add').boundingBox();
    if (!lastCard || !cell || !plus) throw new Error('no + cell');
    expect(cell.y >= lastCard.y + lastCard.height - 1 || cell.x >= lastCard.x + lastCard.width - 1, 'the + comes after the last card').toBe(true);
    expect(Math.abs(plus.x + plus.width / 2 - (cell.x + cell.width / 2))).toBeLessThan(2);

    const tops = await page.getByTestId('campaign-item').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    if (size.width >= 1920) {
      // Product rows in 2 columns; the banner on the right of the settings.
      expect(tops[0]).toBe(tops[1]);
      const name = await page.getByTestId('campaign-name').boundingBox();
      const preview = await page.locator('.cmpa-box--details > .cmpa-preview').boundingBox();
      if (!name || !preview) throw new Error('no settings');
      expect(preview.x).toBeGreaterThan(name.x + name.width);
    }
    if (size.width < 1024) expect(tops[1]).toBeGreaterThan(tops[0]);
    if (size.width >= 1024) {
      // The page fills the space beside the sidebar (no big empty area).
      const body = await page.locator('.cmpa-page .adm-fpage__body').boundingBox();
      if (!body) throw new Error('no body');
      expect(size.width - (body.x + body.width)).toBeLessThan(80);
    }
    // Bundle names are never cut.
    const cut = await page
      .getByTestId('bundle-name')
      .evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).scrollWidth > (e as HTMLInputElement).clientWidth).length);
    expect(cut).toBe(0);

    for (const scheme of ['light', 'dark'] as const) {
      await setTheme(page, scheme);
      await page.screenshot({ path: `${FIX83_SHOTS}/editor-${size.label}-${scheme}.png`, fullPage: true });
    }
  });
}
