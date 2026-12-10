import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';

// Fix 85: the customer campaign page. One chip row in a glass bar that
// sticks to the top (hides on scrolling down, back on scrolling up),
// products first and bundles after them, and for the Winter style the
// frost picture with falling snow behind the page.
//
// Everything is MADE UP inside the test browser (campaign, products,
// bundles); nothing is written to Supabase. Photos are Storage links that
// ./fixtures answers with a tiny placeholder. The frost picture comes from
// public/ (Vercel), not Supabase.

test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-85-screens';
const SLUG = 'winter-sale-f85';
const CAMPAIGN_ID = 'f85-campaign';
const PHONE = { width: 360, height: 780 };

interface Fake {
  id: string;
  name: string;
  retail: number;
  offer: number | null;
  stock: number;
}
const A: Fake = { id: randomUUID(), name: 'F85 Cocoa Body Butter', retail: 1800, offer: 1600, stock: 40 };
const B: Fake = { id: randomUUID(), name: 'F85 Aloe Hand Cream', retail: 1200, offer: null, stock: 40 };
const C: Fake = { id: randomUUID(), name: 'F85 Bright Lip Balm', retail: 600, offer: null, stock: 40 };
const D: Fake = { id: randomUUID(), name: 'F85 Dew Night Serum', retail: 1500, offer: null, stock: 40 };
const FAKES = [A, B, C, D];

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function json(body: unknown) {
  return { status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}

async function mockRpc(page: Page, fn: string, reply: () => unknown): Promise<void> {
  await page.route(new RegExp(`/rest/v1/rpc/${fn}(\\?|$)`), (route: Route) => route.fulfill(json(reply())));
}

function fakePhoto(f: Fake): string {
  return `https://f85test.supabase.co/storage/v1/object/public/product-images/card/${f.id}.webp`;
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
        sku: `F85-${f.id.slice(0, 6)}`,
        slug: `f85-${f.id.slice(0, 8)}`,
        name: f.name,
        retail_price: f.retail,
        offer_price: f.offer,
        image_urls: [fakePhoto(f)],
        image_urls_thumb: [fakePhoto(f)],
        is_active: true,
        stock_status: 'in_stock',
        stock_quantity: f.stock,
        keep_selling: false,
        brand_id: null,
        is_featured: false,
      };
    });
    await route.fulfill({ response, json: [...rows, ...body] });
  });
}

/** 10% off everything; the butter already has an offer, so it saves most. */
function campaignJson(style: 'winter' | 'plain') {
  return {
    id: CAMPAIGN_ID,
    name: style === 'winter' ? 'Winter Sale F85' : 'Plain Sale F85',
    slug: SLUG,
    style,
    discount_mode: 'own_price',
    percent: null,
    starts_at: new Date(Date.now() - 3600_000).toISOString(),
    ends_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
    button_label: null,
    free_delivery_from: 3000,
    items: [
      { product_id: B.id, variant_id: null, campaign_price: 1100, sort_order: 0 },
      { product_id: A.id, variant_id: null, campaign_price: 1200, sort_order: 100 },
      { product_id: D.id, variant_id: null, campaign_price: 1400, sort_order: 200 },
      { product_id: C.id, variant_id: null, campaign_price: 550, sort_order: 300 },
    ],
  };
}

const item = (f: Fake) => ({ product_id: f.id, variant_id: null, quantity: 1 });
const BUNDLES = [
  { id: 'f85-hands', campaign_id: CAMPAIGN_ID, name: 'Soft Hands Set', bundle_price: 2100, is_live: true, items: [item(A), item(B)] },
  { id: 'f85-night', campaign_id: CAMPAIGN_ID, name: 'Night Care Duo', bundle_price: 1800, is_live: true, items: [item(C), item(D)] },
];

async function setTheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, scheme);
}

async function open(page: Page, style: 'winter' | 'plain', withBundles: boolean): Promise<void> {
  await page.setViewportSize(PHONE);
  await withFakeProducts(page);
  await mockRpc(page, 'live_campaigns', () => [campaignJson(style)]);
  await mockRpc(page, 'live_campaign_bundles', () => (withBundles ? BUNDLES : []));
  await page.goto(`/campaign/${SLUG}`);
  await expect(page.locator('.cmp-page__grid .product-card')).toHaveCount(4, { timeout: 20_000 });
}

/** Scrolls the way a finger does, a step at a time, so scroll events fire. */
async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate(async (target) => {
    const start = window.scrollY;
    for (let i = 1; i <= 8; i++) {
      window.scrollTo(0, start + ((target - start) * i) / 8);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
  }, y);
  await page.waitForTimeout(400);
}

async function barShown(page: Page): Promise<boolean> {
  return page.getByTestId('campaign-bar').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && !el.classList.contains('f85-bar--hidden');
  });
}

/** Orange-filled elements. */
async function orangeCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const orange = ['rgb(255, 122, 69)', 'rgb(242, 89, 42)'];
    return [...document.querySelectorAll('.cmp-page *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return orange.includes(getComputedStyle(el).backgroundColor) && r.width > 0 && r.height > 0;
    }).length;
  });
}

async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= 12; i++) {
    const x = from.x + ((to.x - from.x) * i) / 12;
    const y = from.y + ((to.y - from.y) * i) / 12;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(500);
}

test('winter: frost picture and snow behind, one chip row, products then bundles, bar hides and comes back', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, 'winter', true);
  const backdrop = page.locator('.f85-backdrop');
  await expect(backdrop).toHaveCount(1);
  expect(await backdrop.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('/campaign/winter-bg.webp');
  expect(await backdrop.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
  await expect(page.locator('.f85-snow')).toHaveCount(1);
  const picture = await page.request.get('/campaign/winter-bg.webp');
  expect(picture.ok(), 'the frost picture is served from public/').toBe(true);

  // One row: All, Bundle deals, Biggest discount, the categories, A to Z.
  const row = page.getByTestId('campaign-chips').locator('button');
  await expect(row.nth(0)).toHaveText('All');
  await expect(row.nth(1)).toHaveText('Bundle deals');
  await expect(row.nth(2)).toHaveText('Biggest discount');
  await expect(row.last()).toHaveText('A to Z');
  await expect(page.locator('.cmp-page__grid .f85-heading')).toHaveText(['Products', 'Bundle deals']);
  const grid = await page.locator('.cmp-page__grid .product-grid').boundingBox();
  const bundlesTop = await page.getByTestId('campaign-bundles').evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  if (!grid) throw new Error('no grid');
  expect(bundlesTop, 'bundles come after the products').toBeGreaterThanOrEqual(grid.y + grid.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, scheme);
    await scrollTo(page, 0);
    await page.waitForTimeout(600);
    expect(await orangeCount(page), `one orange: Bundle deals (${scheme})`).toBe(1);
    await page.screenshot({ path: `${SHOTS}/winter-top-360-${scheme}.png` });

    await scrollTo(page, 900);
    expect(await barShown(page), 'scrolling down hides the bar').toBe(false);
    await page.screenshot({ path: `${SHOTS}/winter-scrolled-down-360-${scheme}.png` });

    await scrollTo(page, 760);
    expect(await barShown(page), 'scrolling up brings the bar back').toBe(true);
    const bar = await page.getByTestId('campaign-bar').boundingBox();
    expect(bar?.y ?? -1, 'the bar sticks to the top').toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${SHOTS}/winter-scrolled-up-360-${scheme}.png` });

    // "Bundle deals": only the bundles, brought into view.
    await page.getByTestId('campaign-chip-bundles').click();
    await expect(page.locator('.cmp-page__grid .product-grid')).toHaveCount(0);
    await expect(page.getByTestId('bundle-card')).toHaveCount(2);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${SHOTS}/winter-bundle-deals-360-${scheme}.png` });

    // A sort from "Bundle deals" goes back to All, in the new order.
    await page.getByTestId('campaign-sort-discount').click();
    await expect(page.getByTestId('campaign-sort-discount')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.cmp-page__grid .product-grid')).toHaveCount(1);
    await expect(page.locator('.cmp-page__grid .product-card__name').first()).toHaveText(A.name);
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${SHOTS}/winter-biggest-discount-360-${scheme}.png` });
    await page.getByTestId('campaign-sort-discount').click();
    await expect(page.locator('.cmp-page__grid .product-card__name').first()).toHaveText(B.name);
  }
  await setTheme(page, 'light');
});

test('a finger on the chip row: the page still scrolls up and down, the row scrolls sideways', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, 'winter', true);
  await scrollTo(page, 300);
  const chips = page.getByTestId('campaign-chips');
  const box = await chips.boundingBox();
  if (!box) throw new Error('no chip row');
  const y = box.y + box.height / 2;

  const before = await page.evaluate(() => window.scrollY);
  await touchDrag(page, { x: box.x + 60, y }, { x: box.x + 60, y: y - 250 });
  expect(await page.evaluate(() => window.scrollY), 'vertical scroll works on the chip row').toBeGreaterThan(before + 50);

  const wide = await chips.evaluate((el) => el.scrollWidth > el.clientWidth);
  if (wide) {
    await scrollTo(page, 300);
    const now = await chips.boundingBox();
    if (!now) throw new Error('no chip row');
    const rowY = now.y + now.height / 2;
    await touchDrag(page, { x: now.x + now.width - 30, y: rowY }, { x: now.x + 30, y: rowY });
    expect(await chips.evaluate((el) => el.scrollLeft), 'the chip row scrolls sideways').toBeGreaterThan(20);
  }
});

test('plain: no frost picture, today\'s background, the same chip row', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, 'plain', true);
  await expect(page.locator('.f85-backdrop')).toHaveCount(0);
  await expect(page.locator('.f85-winter')).toHaveCount(0);
  await expect(page.getByTestId('campaign-chip-bundles')).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, scheme);
    await page.waitForTimeout(400);
    expect(await orangeCount(page), `one orange: Bundle deals (${scheme})`).toBe(1);
    await page.screenshot({ path: `${SHOTS}/plain-top-360-${scheme}.png` });
  }
  await setTheme(page, 'light');
});
