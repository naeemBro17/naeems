import { mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';
import type { Browser, BrowserContext, Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD, SUPABASE_ANON_KEY, SUPABASE_URL } from './helpers/env';
import {
  insert,
  passwordSession,
  remove,
  select,
  useSessionInPage,
  type TestSession,
} from './helpers/api';
import { tryDeleteTestOrders } from './helpers/orderCleanup';
import { signInAsTestCustomer } from './helpers/auth';
import { shopDataChanged, useLiveShopReads } from './helpers/shopReadCache';

// Batch 33 (reports/batch-33.txt). Everything here uses its own test
// products (names start with PREFIX): created in beforeAll, deleted in
// afterAll with their uploaded photos and the test orders. Real products,
// orders and photos are never touched.

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.describe.configure({ mode: 'serial' });

const PREFIX = 'E2E B33';
const SHOTS = 'reports/batch-33-screens';
const BUCKET = 'product-images';

let admin: TestSession;
let customer: TestSession;
let categoryId = '';
const createdOrderIds: string[] = [];
/** Test product id → its photos as saved (full URLs). */
let imageProductId = '';
let savedUrls: string[] = [];

const ADDRESS = {
  zoneId: 'inside_dhaka',
  address: {
    fullName: 'E2E Test Customer',
    phone: '01712345678',
    division: 'Dhaka',
    district: 'Dhaka',
    thana: 'Gulshan',
    fullAddress: '123 Test Road (e2e)',
  },
  promo: null,
  lastOrder: null,
};

function png(r: number, g: number, b: number): Buffer {
  const img = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = r;
    img.data[i + 1] = g;
    img.data[i + 2] = b;
    img.data[i + 3] = 255;
  }
  return PNG.sync.write(img);
}

const file = (name: string, buf: Buffer) => ({ name, mimeType: 'image/png', buffer: buf });

async function makeProduct(n: number, stock: number, active: boolean, price = 1000): Promise<{ id: string; name: string }> {
  const stamp = `${n}-${Date.now() % 1_000_000}`;
  const name = `${PREFIX} Product ${stamp}`;
  const row0 = {
    sku: `E2E-B33-${stamp}`,
    slug: `e2e-b33-${stamp}`,
    name,
    category_id: categoryId,
    retail_price: price,
    stock_status: 'in_stock',
    stock_quantity: stock,
    is_active: active,
  };
  // Batch 51: these products sell only from stock ("just sold out" needs a
  // real stock); before migration-052 there is no such column.
  let res = await insert(admin.accessToken, 'products', { ...row0, keep_selling: false }, false);
  if (!res.ok && /keep_selling/.test(res.error ?? '')) res = await insert(admin.accessToken, 'products', row0, false);
  expect(res.ok, res.error ?? '').toBe(true);
  const row = await select<{ id: string }[]>(admin.accessToken, `products?select=id&sku=eq.E2E-B33-${stamp}`);
  return { id: row.data![0].id, name };
}

/** Sets the test product's photo list (no row back: the wholesale price
 *  column cannot be read, even by admins). */
async function setImages(patch: { image_urls: string[] }): Promise<{ ok: boolean; error: string | null }> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${imageProductId}`, {
    method: 'PATCH',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${admin.accessToken}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(patch),
  });
  // Fix 73.1: a write the browser does not see: the shop-read cache forgets.
  shopDataChanged();
  return { ok: res.ok, error: res.ok ? null : await res.text() };
}

function storagePath(url: string | null): string | null {
  return url?.split(`/object/public/${BUCKET}/`)[1]?.split('?')[0] ?? null;
}

async function cleanUp(): Promise<void> {
  // Fix 87: the answer is checked and tried again (helpers/orderCleanup).
  const ordersLeft = await tryDeleteTestOrders(admin.accessToken, createdOrderIds, { lock: true });
  createdOrderIds.length = 0;
  const rows = await select<{ id: string; image_urls: string[] | null; image_urls_thumb: string[] | null }[]>(
    admin.accessToken,
    `products?select=id,image_urls,image_urls_thumb&name=like.${encodeURIComponent(PREFIX)}*`
  );
  const paths: string[] = [];
  for (const p of rows.data ?? []) {
    for (const u of [...(p.image_urls ?? []), ...(p.image_urls_thumb ?? [])]) {
      const path = storagePath(u);
      if (path && path.startsWith('products/')) paths.push(path);
    }
    await remove(admin.accessToken, `products?id=eq.${p.id}`);
  }
  if (paths.length > 0) {
    await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
      method: 'DELETE',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${admin.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: paths }),
    });
  }
  if (ordersLeft) throw ordersLeft;
}

test.beforeAll(async () => {
  test.setTimeout(60_000);
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  customer = await passwordSession(E2E_EMAIL, E2E_PASSWORD);
  const cats = await select<{ id: string }[]>(null, 'categories?select=id&limit=1');
  categoryId = cats.data![0].id;
  await cleanUp();
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await cleanUp();
});

/* ---------------------------------------------------------------- Part 1 */

const items = (page: Page) => page.getByTestId('image-uploader-item');

/** The storage file id (uuid) each thumbnail shows, in row order. */
async function rowOrder(page: Page): Promise<string[]> {
  return items(page).evaluateAll((lis) =>
    lis.map((li) => {
      const src = li.querySelector('img')?.getAttribute('src') ?? '';
      return src.match(/([0-9a-f-]{36})\.webp/)?.[1] ?? src;
    })
  );
}

const uuidOf = (url: string) => url.match(/([0-9a-f-]{36})\.webp/)![1];

async function openEditor(page: Page): Promise<void> {
  await useSessionInPage(page, admin);
  await page.goto(`/admin/products/${imageProductId}/edit`);
  await expect(page.getByTestId('product-page')).toBeVisible({ timeout: 20_000 });
}

async function expectAllLoaded(page: Page, count: number): Promise<void> {
  await expect(items(page)).toHaveCount(count);
  await expect
    .poll(
      () =>
        // Fix 167: the tile's own picture (a new photo's preview copies sit under it).
        items(page)
          .locator('img.image-uploader__thumb')
          .evaluateAll((imgs) => (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth > 0).length),
      { timeout: 15_000 }
    )
    .toBe(count);
  await expect(page.getByTestId('image-uploader-placeholder')).toHaveCount(0);
  // Pointer and touch input only reach what is on screen. Batch 62: in the
  // middle of it (the photos are big tiles now, and the phone's docked
  // Save bar covers the bottom of the screen).
  await items(page).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(150);
}

async function saveAndRead(page: Page): Promise<{ urls: string[]; thumbs: string[] }> {
  await page.getByRole('button', { name: 'Save changes' }).click();
  // Rich-text editor fix Part 3: Save now stays on the Edit page and says
  // "Saved" (it used to go back to the list).
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/edit$/);
  const row = await select<{ image_urls: string[]; image_urls_thumb: string[] }[]>(
    admin.accessToken,
    `products?select=image_urls,image_urls_thumb&id=eq.${imageProductId}`
  );
  return { urls: row.data![0].image_urls, thumbs: row.data![0].image_urls_thumb ?? [] };
}

function expectThumbsLinked(saved: { urls: string[]; thumbs: string[] }): void {
  expect(saved.thumbs).toHaveLength(saved.urls.length);
  saved.urls.forEach((u, i) => {
    // Batch 40: the 480 px card copy lives in card/.
    expect(storagePath(saved.thumbs[i])).toBe(`products/card/${uuidOf(u)}.webp`);
  });
}

test('Part 1: add 2 photos, then a 3rd — all three previews are real images, "Main" on the first, saved in order', async ({ page }) => {
  test.setTimeout(90_000);
  imageProductId = (await makeProduct(1, 5, false)).id;
  await openEditor(page);
  const input = page.getByLabel('Choose product image files');
  await input.setInputFiles([file('red.png', png(220, 40, 40)), file('green.png', png(40, 180, 60))]);
  await expectAllLoaded(page, 2);
  await input.setInputFiles([file('blue.png', png(40, 70, 220))]);
  await expectAllLoaded(page, 3);
  await expect(items(page).first().getByText('Main', { exact: true })).toBeVisible();
  await expect(page.getByText('Main', { exact: true })).toHaveCount(1);
  // Never the browser's broken-image icon.
  const broken = await page.locator('.image-uploader img').evaluateAll(
    (imgs) => (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0).length
  );
  expect(broken).toBe(0);

  const saved = await saveAndRead(page);
  expect(saved.urls).toHaveLength(3);
  expectThumbsLinked(saved);
  savedUrls = saved.urls;
});

test.describe('Part 1 on PC (mouse)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test('drag with the mouse reorders the photos and the order is saved', async ({ page }) => {
    test.setTimeout(90_000);
    test.skip(savedUrls.length !== 3, 'Needs the photos saved by the first Part 1 test.');
    await openEditor(page);
    await expectAllLoaded(page, 3);
    const [r, g, b] = savedUrls.map(uuidOf);
    expect(await rowOrder(page)).toEqual([r, g, b]);

    const from = (await items(page).nth(2).boundingBox())!;
    const to = (await items(page).nth(0).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 - 12, from.y + from.height / 2, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2 - 10, to.y + to.height / 2, { steps: 15 });
    await page.waitForTimeout(250);
    await page.mouse.up();
    await expect.poll(() => rowOrder(page)).toEqual([b, r, g]);
    await expect(items(page).first().getByText('Main', { exact: true })).toBeVisible();

    const saved = await saveAndRead(page);
    expect(saved.urls.map(uuidOf)).toEqual([b, r, g]);
    expectThumbsLinked(saved);
    savedUrls = saved.urls;
  });

  test('keyboard: space, arrow, space moves a photo', async ({ page }) => {
    test.setTimeout(60_000);
    test.skip(savedUrls.length !== 3, 'Needs the photos saved by the first Part 1 test.');
    await openEditor(page);
    await expectAllLoaded(page, 3);
    const [x, y, z] = savedUrls.map(uuidOf);
    await items(page).first().focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    await page.keyboard.press('Space');
    await expect.poll(() => rowOrder(page)).toEqual([y, x, z]);
  });
});

test('Part 1 on a phone (touch): long-press and drag reorders; a quick swipe does not', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(savedUrls.length !== 3, 'Needs the photos saved by the first Part 1 test.');
  await openEditor(page);
  await expectAllLoaded(page, 3);
  const [first, second, third] = savedUrls.map(uuidOf);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });

  const a = (await items(page).nth(0).boundingBox())!;
  const c = (await items(page).nth(2).boundingBox())!;
  const ay = a.y + a.height / 2;

  // A quick swipe (no hold) never lifts a photo.
  await touch('touchStart', a.x + a.width / 2, ay);
  for (let i = 1; i <= 6; i += 1) await touch('touchMove', a.x + a.width / 2 + i * 15, ay);
  await touch('touchEnd', 0, 0);
  await page.waitForTimeout(300);
  expect(await rowOrder(page)).toEqual([first, second, third]);

  // Hold ~300 ms, then drag the first photo to the end.
  await touch('touchStart', a.x + a.width / 2, ay);
  await page.waitForTimeout(350);
  const steps = 15;
  const endX = c.x + c.width / 2 + 10;
  for (let i = 1; i <= steps; i += 1) {
    await touch('touchMove', a.x + a.width / 2 + ((endX - (a.x + a.width / 2)) * i) / steps, ay);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(250);
  await touch('touchEnd', 0, 0);
  await expect.poll(() => rowOrder(page)).toEqual([second, third, first]);

  const saved = await saveAndRead(page);
  expect(saved.urls.map(uuidOf)).toEqual([second, third, first]);
  expectThumbsLinked(saved);
  savedUrls = saved.urls;
});

test('Part 1: a photo that cannot load shows a placeholder with Retry, never a broken image', async ({ page }) => {
  test.setTimeout(60_000);
  test.skip(savedUrls.length !== 3, 'Needs the photos saved by the first Part 1 test.');
  // Fix 73.1: the photo list is changed outside the browser (setImages) and
  // the editor must show exactly what the database now holds: live reads.
  useLiveShopReads(page);
  const name = `e2e-b33-missing-${Date.now()}`;
  const missing = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/products/${name}.webp`;
  // Batch 40: Storage files are placeholders in tests; this one answers the
  // way Storage does for a file that isn't there. Batch 61: its small card
  // copy too (products/card/…), which the editor tries first.
  await page.route((url) => url.href.includes(`/${BUCKET}/products/`) && url.href.includes(name), (route) =>
    route.fulfill({ status: 400, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"statusCode":"404","error":"not_found","message":"Object not found"}' })
  );
  const res = await setImages({
    image_urls: [...savedUrls, missing],
  });
  expect(res.ok, res.error ?? '').toBe(true);
  await openEditor(page);
  await expect(items(page)).toHaveCount(4);
  const placeholder = page.getByTestId('image-uploader-placeholder');
  await expect(placeholder).toHaveCount(1, { timeout: 15_000 });
  await expect(placeholder.getByRole('button', { name: /did not load — retry/ })).toBeVisible();
  const broken = await page.locator('.image-uploader img').evaluateAll(
    (imgs) => (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0).length
  );
  expect(broken).toBe(0);
  // Retry asks again (still missing here) and comes back to the placeholder.
  await placeholder.getByRole('button', { name: /retry/ }).click();
  await expect(page.getByTestId('image-uploader-placeholder')).toHaveCount(1, { timeout: 15_000 });
  // Put the saved photos back as they were.
  await setImages({ image_urls: savedUrls });
});

/* ---------------------------------------------------------------- Part 2 */

test('Part 2: the search ring follows the rounded field; a tap draws no square box; tap highlight transparent', async ({ page }) => {
  await page.goto('/search');
  const input = page.locator('.search-bar__input').first();
  await expect(input).toBeVisible({ timeout: 15_000 });

  const look = () =>
    input.evaluate((el) => {
      const s = getComputedStyle(el);
      const wrap = getComputedStyle(el.closest('.search-bar') as HTMLElement);
      return {
        ring: s.boxShadow,
        radius: s.borderTopLeftRadius,
        outline: s.outlineStyle,
        wrapShadow: wrap.boxShadow,
        wrapRadius: wrap.borderTopLeftRadius,
      };
    });

  // Keyboard focus: the ring is drawn by the field itself, so its corners
  // are the field's own; the square wrapper draws nothing.
  await page.keyboard.press('Shift');
  await input.focus();
  const kb = await look();
  expect(kb.ring).toContain('rgba(255, 122, 69');
  expect(kb.radius).toBe('13px');
  expect(kb.wrapShadow).toBe('none');

  // Tap: still no square box.
  await input.blur();
  await input.tap();
  const tapped = await look();
  expect(tapped.wrapShadow).toBe('none');
  expect(tapped.outline).toBe('none');

  const tap = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('-webkit-tap-highlight-color'));
  expect(tap.replace(/\s/g, '')).toMatch(/^(transparent|rgba\(0,0,0,0\))$/);
});

test.describe('Part 2 with a mouse', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test('a click shows no outline; the keyboard ring is rounded on plain links', async ({ page }) => {
    await page.goto('/search');
    const input = page.locator('.search-bar__input').first();
    await expect(input).toBeVisible({ timeout: 15_000 });
    // A plain button clicked with the mouse: focused, but no outline.
    const button = page.locator('main button, header button').first();
    await button.evaluate((el) => el.addEventListener('click', (e) => e.preventDefault(), { capture: true }));
    await page.mouse.click(1, 1);
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const clicked = await button.evaluate((el) => ({
      focusVisible: el.matches(':focus-visible'),
      outline: getComputedStyle(el).outlineStyle,
    }));
    await page.mouse.up();
    if (!clicked.focusVisible) expect(clicked.outline).toBe('none');

    // Keyboard on a plain text link with no corners of its own: rounded ring.
    // Batch 71: Home's "All brands" link.
    await page.goto('/');
    const link = page.locator('.b71-sec a[href="/brands"]').first();
    if ((await link.count()) > 0) {
      // Batch 34: the ring follows real focus-moving keys (Tab), not Shift.
      await page.keyboard.press('Tab');
      await link.focus();
      const ring = await link.evaluate((el) => ({
        outline: getComputedStyle(el).outlineStyle,
        radius: getComputedStyle(el).borderTopLeftRadius,
      }));
      expect(ring.outline).toBe('solid');
      expect(ring.radius).toBe('8px');
    }
  });
});

/* ---------------------------------------------------------------- Part 3 */

/* Batch 61: the live shop runs Inventory mode, so a made-up product's
 * stock is always 0 (it has no lots) and these tests can no longer give it
 * a real stock. Stock is answered in the browser instead: the rows the
 * shop reads (products_view, and products for the admin) carry the stock
 * set here, and an order of more than that is refused the way the database
 * refuses it. "Someone else buys the last one" lowers the number here.
 * No order is placed and nothing is saved. */
type StockTable = Map<string, { name: string; stock: number }>;

function stockRow(row: Record<string, unknown>, table: StockTable): Record<string, unknown> {
  const line = table.get(String(row.id));
  if (!line) return row;
  return {
    ...row,
    keep_selling: false,
    ...('in_hand' in row ? { in_hand: line.stock > 0 } : {}),
    ...('stock_quantity' in row ? { stock_quantity: line.stock } : {}),
    ...('stock_status' in row ? { stock_status: line.stock > 0 ? 'in_stock' : 'out_of_stock' } : {}),
  };
}

async function mockStock(context: BrowserContext, table: StockTable): Promise<void> {
  const dress = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as Record<string, unknown>[] | Record<string, unknown>;
    const json = Array.isArray(body) ? body.map((r) => stockRow(r, table)) : body && 'id' in body ? stockRow(body, table) : body;
    await route.fulfill({ response: res, json });
  };
  await context.route(/\/rest\/v1\/products_view\?/, dress);
  await context.route(/\/rest\/v1\/products\?/, dress);
  const refuse = (route: Route, message: string) =>
    route.fulfill({
      status: 400,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ code: 'P0001', message, details: null, hint: null }),
    });
  const short = (items: { product_id?: string; quantity?: number }[]) =>
    items
      .map((i) => ({ item: i, line: table.get(String(i.product_id)) }))
      .filter((x) => x.line && (x.item.quantity ?? 0) > x.line.stock);
  await context.route(/\/rest\/v1\/rpc\/place_order(_wallet)?$/, (route) => {
    const body = route.request().postDataJSON() as { p_items?: { product_id?: string; quantity?: number }[] };
    const over = short(body.p_items ?? []);
    if (over.length === 0) return route.fallback();
    return refuse(route, `Only ${over[0].line!.stock} of "${over[0].line!.name}" left in stock.`);
  });
  await context.route(/\/rest\/v1\/rpc\/admin_create_order(_v2)?$/, (route) => {
    const body = route.request().postDataJSON() as { p_items?: { product_id?: string; quantity?: number }[]; p_allow_negative_stock?: boolean };
    const over = short(body.p_items ?? []);
    if (over.length === 0 || body.p_allow_negative_stock) return route.fallback();
    const warning = over.map((x) => ({ unit: 'pcs', available: x.line!.stock, requested: x.item.quantity, product_name: x.line!.name, variant_label: null }));
    return refuse(route, `STOCK_WARNING:${JSON.stringify(warning)}`);
  });
}

async function seedCart(page: Page, lines: { id: string; quantity: number; price: number }[]): Promise<void> {
  const cart = lines.map((l) => ({ productId: l.id, variantId: null, variantLabel: null, quantity: l.quantity, priceAtAdd: l.price }));
  await page.addInitScript(
    ([c, s]) => {
      if (window.sessionStorage.getItem('e2e-b33-seeded')) return;
      window.sessionStorage.setItem('e2e-b33-seeded', '1');
      window.localStorage.setItem('nph_cart', c);
      window.sessionStorage.setItem('nph_checkout_state', s);
    },
    [JSON.stringify(cart), JSON.stringify(ADDRESS)]
  );
}

async function totalShown(page: Page): Promise<number> {
  const text = await page.getByTestId('summary-total').locator('b').innerText();
  return Number(text.replace(/[^0-9.]/g, ''));
}

test('Part 3: two carts, one last unit — the second gets "just sold out", the line goes, totals follow', async ({ page }) => {
  test.setTimeout(90_000);
  const last = await makeProduct(31, 1, true, 1500);
  const other = await makeProduct(32, 5, true, 700);
  const table: StockTable = new Map([
    [last.id, { name: last.name, stock: 1 }],
    [other.id, { name: other.name, stock: 5 }],
  ]);
  await mockStock(page.context(), table);
  await signInAsTestCustomer(page);
  await seedCart(page, [
    { id: last.id, quantity: 1, price: 1500 },
    { id: other.id, quantity: 1, price: 700 },
  ]);
  await page.goto('/checkout/summary');
  await expect(page.getByRole('button', { name: /Place order/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('stock-notice')).toHaveCount(0);
  // Both lines (and their prices) are in before the total is read.
  await expect(page.getByTestId('summary-item')).toHaveCount(2);
  await expect.poll(() => totalShown(page)).toBeGreaterThan(1500 + 700);
  // Batch 62: the page first shows the saved copy of the shop's settings;
  // the total is read once the fresh ones (this test's) are in.
  await page.waitForLoadState('networkidle');
  const before = await totalShown(page);
  // Fix 175: the test customer has no kept orders, so the FIRST-ORDER coupon
  // (from ৳1,500, lib/firstOrder.ts) may be on this ৳2,200 cart. It is read
  // from the bill, and it must go with the line, since ৳700 is under ৳1,500.
  const promoRow = page.getByTestId('summary-promo-row');
  const promoBefore = (await promoRow.count()) > 0 ? Number((await promoRow.innerText()).replace(/^[\s\S]*?([\d,.]+)\s*$/, '$1').replace(/,/g, '')) : 0;

  // Someone else buys the last unit first.
  table.set(last.id, { name: last.name, stock: 0 });

  await page.getByRole('button', { name: /Place order/i }).click();
  const notice = page.getByTestId('stock-notice');
  await expect(notice).toContainText(`Sorry, ${last.name} just sold out.`, { timeout: 15_000 });
  await expect(notice).toContainText("We've updated your cart.");
  await expect(page.locator('.b67-error')).toHaveCount(0);
  const lines = page.getByTestId('summary-item');
  await expect(lines.filter({ hasText: last.name })).toHaveCount(0);
  await expect(lines.filter({ hasText: other.name })).toHaveCount(1);
  await expect(promoRow).toHaveCount(0);
  await expect.poll(() => totalShown(page)).toBe(before - 1500 + promoBefore);
  await expect(page.getByText(/left in stock|out of stock/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Place order/i })).toBeEnabled();
});

test('Part 3: fewer left than in the cart — "Only 1 left", quantity lowered (cart page check on open)', async ({ page }) => {
  test.setTimeout(60_000);
  const few = await makeProduct(33, 3, true, 900);
  // Someone else bought 2 of the 3 before the cart opens.
  await mockStock(page.context(), new Map([[few.id, { name: few.name, stock: 1 }]]));
  await signInAsTestCustomer(page);
  await seedCart(page, [{ id: few.id, quantity: 3, price: 900 }]);

  await page.goto('/cart');
  const notice = page.getByTestId('stock-notice');
  // Batch 51: no stock number in the message any more.
  await expect(notice).toContainText(`We've lowered ${few.name} to what we have left.`, { timeout: 20_000 });
  await expect(page.getByTestId('cart-qty').first()).toHaveText('1');
  await notice.getByRole('button', { name: 'Close message' }).click();
  await expect(notice).toHaveCount(0);
});

test('Part 3: admin New order — the line itself says it sold out', async ({ page }) => {
  test.setTimeout(90_000);
  const one = await makeProduct(34, 1, true, 1200);
  const table: StockTable = new Map([[one.id, { name: one.name, stock: 1 }]]);
  await mockStock(page.context(), table);
  await useSessionInPage(page, admin);
  await page.goto('/admin/orders/new');
  const form = page.getByTestId('new-order-page');
  await expect(form).toBeVisible({ timeout: 20_000 });
  await form.getByRole('button', { name: 'Phone', exact: true }).click();
  await page.locator('#manual-order-name').fill('E2E B33 Stock Race');
  await page.locator('#manual-order-phone').fill('01799990033');
  await page.locator('#manual-order-division').click();
  await page.getByPlaceholder('Search division...').fill('Dhaka');
  await page.locator('.picker-sheet__row', { hasText: /^Dhaka$/ }).first().click();
  await page.locator('#manual-order-district').click();
  await page.getByPlaceholder('Search district...').fill('Dhaka');
  await page.locator('.picker-sheet__row', { hasText: /^Dhaka$/ }).first().click();
  await page.locator('#manual-order-address').fill('House 33, Road 3 (e2e)');
  await page.getByPlaceholder('Search product name', { exact: true }).fill(one.name);
  await page.getByTestId('manual-product-result').filter({ hasText: one.name }).first().click();
  await expect(page.getByTestId('line-stock-error')).toHaveCount(0);

  // A website customer buys the last one while the form is open.
  table.set(one.id, { name: one.name, stock: 0 });

  await form.getByRole('button', { name: 'Create order' }).click();
  // Batch 39: the question is "Not in stock — sell anyway?" now.
  const ask = page.getByRole('dialog', { name: 'Not in stock. Sell anyway?' });
  await expect(ask).toBeVisible({ timeout: 15_000 });
  await ask.getByRole('button', { name: 'Go back' }).click();
  await expect(page.getByTestId('line-stock-error')).toHaveText('Sold out: none left in stock');
});

/* ----------------------------------------------------------- Screenshots */

async function shotContext(browser: Browser, width: number, theme: 'light' | 'dark') {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
  });
  const page = await context.newPage();
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
  return { context, page };
}

test('Screenshots: photos row (Main, dragging), search focus (keyboard, tap), "just sold out"', async ({ browser }) => {
  test.setTimeout(240_000);
  test.skip(savedUrls.length !== 3, 'Needs the photos saved by the first Part 1 test.');
  const sold = await makeProduct(35, 1, true, 1100);
  const keep = await makeProduct(36, 5, true, 600);
  // The last one is already sold (answered in the browser, see mockStock).
  const soldOut: StockTable = new Map([
    [sold.id, { name: sold.name, stock: 0 }],
    [keep.id, { name: keep.name, stock: 5 }],
  ]);

  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark'] as const) {
      const tag = `${width}-${theme}`;
      const { context, page } = await shotContext(browser, width, theme);

      await openEditor(page);
      await expectAllLoaded(page, 3);
      const row = page.locator('.image-uploader');
      await row.scrollIntoViewIfNeeded();
      await row.screenshot({ path: `${SHOTS}/images-row-main-${tag}.png` });
      // Mid-drag (mouse on PC; the phone uses the same lifted look).
      const a = (await items(page).nth(0).boundingBox())!;
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 60, a.y + a.height / 2, { steps: 8 });
      await page.waitForTimeout(300);
      await row.screenshot({ path: `${SHOTS}/images-row-dragging-${tag}.png` });
      await page.keyboard.press('Escape');
      await page.mouse.up();

      await page.goto('/search');
      const input = page.locator('.search-bar__input').first();
      await expect(input).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Shift');
      await input.focus();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/search-focus-keyboard-${tag}.png` });
      await input.blur();
      if (width < 600) await input.tap();
      else await input.click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/search-focus-tapped-${tag}.png` });

      await context.close();

      const shop = await shotContext(browser, width, theme);
      await mockStock(shop.context, soldOut);
      await signInAsTestCustomer(shop.page);
      await seedCart(shop.page, [
        { id: sold.id, quantity: 1, price: 1100 },
        { id: keep.id, quantity: 1, price: 600 },
      ]);
      await shop.page.goto('/cart');
      await expect(shop.page.getByTestId('stock-notice')).toBeVisible({ timeout: 20_000 });
      await shop.page.waitForTimeout(300);
      await shop.page.screenshot({ path: `${SHOTS}/just-sold-out-${tag}.png` });
      await shop.context.unrouteAll({ behavior: 'ignoreErrors' });
      await shop.context.close();
    }
  }
});
