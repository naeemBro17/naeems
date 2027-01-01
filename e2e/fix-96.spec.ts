import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 96: Lot view redesign with "Order" chips, "From Lot" chips on the
// order page, the New order layout (strip, reason line, phone search sheet,
// draft without prices) and "remember my place".
//
// The live shop is never changed:
//   - the database facts the chips read are checked in e2e/sql/fix-96.sql
//     (made-up "F96" products, lots and orders, Inventory mode on, one
//     transaction that is always rolled back);
//   - the Lot view and Order page tests only READ a real lot and its orders;
//     "Pay now" is opened but never saved;
//   - New order uses made-up products answered in the test browser, and
//     Create order is answered in the browser (route.fulfill): no order is
//     written. Storage pictures are placeholders (./fixtures).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-96-screens';
const ID = {
  cleanser: '00000000-0000-4000-8000-0000000096a1',
  toner: '00000000-0000-4000-8000-0000000096a2',
  order: '00000000-0000-4000-8000-0000000096d1',
};
const PRICE = { cleanser: 900, toner: 650 };

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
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

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'nothing overflows sideways').toBeLessThanOrEqual(1);
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
}

/* ------------------------------------------------------------ database */

test('Database: every unit an order took from a lot has its "Sold" movement with the order number (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const script = readFileSync('e2e/sql/fix-96.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(7);
});

/* ------------------------------------------------------------ Lot view */

interface SaleRow {
  order_id: string;
  orders: { order_number: string } | null;
  lot_items: { lot_id: string; lots: { code: string; kind: string } | null } | null;
}

/** A real lot (not the opening stock) that 2 to 25 orders took units from,
 *  and the order numbers that did (read only). */
async function realLotWithSales(): Promise<{ lotId: string; code: string; orders: Set<string> }> {
  const res = await select<SaleRow[]>(admin.accessToken, 'order_item_lots?select=order_id,orders(order_number),lot_items(lot_id,lots(code,kind))&order=seq.desc&limit=400');
  const byLot = new Map<string, { code: string; orders: Set<string> }>();
  for (const r of res.data ?? []) {
    const lot = r.lot_items;
    if (!lot?.lots || lot.lots.kind === 'opening' || !r.orders) continue;
    const entry = byLot.get(lot.lot_id) ?? { code: lot.lots.code, orders: new Set<string>() };
    entry.orders.add(r.orders.order_number);
    byLot.set(lot.lot_id, entry);
  }
  const pick = [...byLot.entries()].find(([, v]) => v.orders.size >= 2 && v.orders.size <= 25) ?? [...byLot.entries()][0];
  if (!pick) throw new Error('no lot with sales on the live shop');
  // Every order that took units from this lot (the whole history, not just the last 400 rows).
  const all = await select<SaleRow[]>(admin.accessToken, `order_item_lots?select=order_id,orders(order_number),lot_items!inner(lot_id)&lot_items.lot_id=eq.${pick[0]}`);
  const orders = new Set((all.data ?? []).map((r) => r.orders?.order_number).filter((n): n is string => Boolean(n)));
  return { lotId: pick[0], code: pick[1].code, orders };
}

async function openLot(page: Page, lotId: string, width: number, theme: 'dark' | 'light' = 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: width > 900 ? 900 : 800 });
  await setTheme(page, theme);
  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=inventory&inv=lot&lot=${lotId}`);
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('inv-movements')).toBeVisible();
}

/** The orange (brand) things on the screen that are visible. */
async function orangeCount(page: Page, scope: string): Promise<number> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return -1;
    let n = 0;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || st.visibility === 'hidden') continue;
      if (st.backgroundColor.replace(/\s/g, '') === 'rgb(255,122,69)') n += 1;
    }
    return n;
  }, scope);
}

let lotPick: { lotId: string; code: string; orders: Set<string> } | null = null;

test('Lot view: seven sections in order; Pay now only when owed, and it opens the same payment entry as Add payments', async ({ page }) => {
  test.setTimeout(120_000);
  lotPick = await realLotWithSales();
  // The lot's payments answered in the browser: first something owed, then nothing.
  let owed = 500;
  await mockRpc(page, 'money_lot_payments', () => ({ landed: 1000, owed, rows: [], supplier_payments: [] }));
  for (const [width, theme] of [
    [390, 'dark'],
    [1280, 'light'],
  ] as const) {
    owed = 500;
    await openLot(page, lotPick.lotId, width, theme);
    const titles = await page.locator('[data-f96-section]').evaluateAll((els) => els.map((e) => e.getAttribute('data-f96-section') ?? ''));
    // Fix 166: from 1180 px two columns (Products, Stock movements | Paid, Costs,
    // Lot overview, Receipts); below that one column in the phone's order.
    expect(titles.map((t) => t.replace(/\s*\(\d+\)$/, ''))).toEqual(
      width >= 1180
        ? ['Products', 'Stock movements', 'Paid for this lot', 'Costs', 'Lot overview', 'Receipts']
        : ['Products', 'Paid for this lot', 'Costs', 'Stock movements', 'Lot overview', 'Receipts']
    );
    const payNow = page.getByTestId('f96-pay-now');
    await expect(payNow).toBeVisible();
    expect(await orangeCount(page, '[data-testid="f96-lot-view"]'), 'Pay now is the one orange thing').toBe(1);
    await expect(page.getByTestId('lot-owed')).toHaveText(/500/);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/lot-view-${width}-${theme}.png`, fullPage: true });
    // Pay now = the same entry as Add payments (nothing is saved).
    await payNow.click();
    await expect(page.getByTestId('lot-pay-rows')).toBeVisible();
    await expect(page.getByTestId('lot-pay-save')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByTestId('lot-pay-change').click();
    await expect(page.getByTestId('lot-pay-rows')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    // Nothing owed: no Pay now.
    owed = 0;
    await page.reload();
    await expect(page.getByTestId('lot-owed')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('f96-pay-now')).toHaveCount(0);
  }
  // Dark at 1280 and light at 390 too (pictures for the report).
  owed = 500;
  await openLot(page, lotPick.lotId, 1280, 'dark');
  await page.screenshot({ path: `${SHOTS}/lot-view-1280-dark.png`, fullPage: true });
  await openLot(page, lotPick.lotId, 390, 'light');
  await page.screenshot({ path: `${SHOTS}/lot-view-390-light.png`, fullPage: true });
});

test('Stock movements: All / Bought / Sold; an Order chip for every order that took units from the lot', async ({ page }) => {
  test.setTimeout(120_000);
  if (!lotPick) lotPick = await realLotWithSales();
  await openLot(page, lotPick.lotId, 390);
  const moves = page.getByTestId('f96-move');
  await expect(moves.first()).toBeVisible();
  const all = await moves.count();

  await page.getByTestId('f96-moves-sold').click();
  await expect(page.getByTestId('f96-moves-sold')).toHaveAttribute('aria-pressed', 'true');
  const sold = await moves.count();
  expect(await moves.evaluateAll((els) => els.every((e) => e.getAttribute('data-type') === 'sale'))).toBe(true);
  // Every Sold row whose order still takes units from this lot has its chip
  // (a sale given back later, by a cancel or an edit, keeps its row but no
  // chip: LotDetailView orderIds), and the chips name exactly the orders in
  // order_item_lots. Fix 178: the live lot now has such given-back sales.
  const sales = await select<{ reference: string | null }[]>(
    admin.accessToken,
    `stock_movements?select=reference,lot_items!inner(lot_id)&lot_items.lot_id=eq.${lotPick.lotId}&movement_type=eq.sale`
  );
  const withChip = (sales.data ?? []).filter((m) => m.reference !== null && lotPick!.orders.has(m.reference)).length;
  expect(withChip).toBeLessThanOrEqual(sold);
  const chips = page.getByTestId('f96-move-order');
  await expect(chips).toHaveCount(withChip);
  const shown = new Set((await chips.allInnerTexts()).map((t) => t.replace(/^Order\s+/, '').trim()));
  expect([...shown].sort()).toEqual([...lotPick.orders].sort());

  await page.getByTestId('f96-moves-bought').click();
  expect(await moves.evaluateAll((els) => els.every((e) => ['purchase', 'opening'].includes(e.getAttribute('data-type') ?? '')))).toBe(true);
  await expect(page.getByTestId('f96-move-order')).toHaveCount(0);
  // The chosen chip is remembered (this tab).
  await page.reload();
  await expect(page.getByTestId('f96-moves-bought')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await page.getByTestId('f96-moves-all').click();
  await expect(moves).toHaveCount(all);
});

test('A Sold chip opens the order; its From Lot chip opens the lot; Back returns to the lot at the same scroll', async ({ page }) => {
  test.setTimeout(150_000);
  if (!lotPick) lotPick = await realLotWithSales();
  await openLot(page, lotPick.lotId, 390);
  await page.getByTestId('f96-moves-sold').click();
  const chip = page.getByTestId('f96-move-order').last();
  await chip.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(0);
  const orderNumber = (await chip.innerText()).replace(/^Order\s+/, '').trim();
  await chip.click();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${orderNumber}$`));
  const fromLot = page.getByTestId('order-item-lot-link').filter({ hasText: lotPick.code });
  await expect(fromLot.first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/order-from-lot-390.png`, fullPage: true });

  // From Lot opens the lot; Back returns to the order.
  await fromLot.first().click();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`lot=${lotPick.lotId}`));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/admin/orders/${orderNumber}$`));
  // Back from the order: the lot, where it was.
  await page.goBack();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeGreaterThan(before - 6);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThanOrEqual(6);
});

/* ------------------------------------------------------------ New order */

/** Two made-up products added to the shop's list (no photos), no live campaign. */
async function madeUpProducts(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json()) as Record<string, unknown>[];
    const base = rows[0] ?? {};
    const make = (over: Record<string, unknown>) => ({
      ...base,
      image_url: null,
      image_urls: [],
      image_urls_thumb: [],
      is_active: true,
      offer_price: null,
      wholesale_price: null,
      region: '',
      size: '',
      stock_status: 'in_stock',
      ...over,
    });
    rows.unshift(
      make({ id: ID.cleanser, name: 'F96 Gentle Cleanser', retail_price: PRICE.cleanser, stock_quantity: 4 }),
      make({ id: ID.toner, name: 'F96 Rose Toner', retail_price: PRICE.toner, stock_quantity: 0, stock_status: 'out_of_stock' })
    );
    await route.fulfill({ response, json: rows });
  });
  await mockRpc(page, 'live_campaigns', () => []);
}

async function openNewOrder(page: Page, width: number, height = 844, theme: 'dark' | 'light' = 'light'): Promise<Record<string, unknown>[]> {
  await page.setViewportSize({ width, height });
  await setTheme(page, theme);
  await useSessionInPage(page, admin);
  await madeUpProducts(page);
  await mockRpc(page, 'admin_find_customers_v2', () => []);
  await page.route(/\/functions\/v1\/steadfast/, (route) => route.fulfill(json({ ok: false })));
  const creates = await mockRpc(page, 'admin_create_order_v2', () => [{ order_id: ID.order, order_number: 'NM-9696' }]);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/admin/orders/new');
  await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
  return creates;
}

const draftKey = () => `naeems.newOrderDraft.${admin.userId}`;

async function clearDraftStorage(page: Page): Promise<void> {
  await page.evaluate((k) => localStorage.removeItem(k), draftKey());
}

/** Adds a product through the dropdown (computer) or by typing (phone, no sheet). */
async function addByTyping(page: Page, name: string): Promise<void> {
  await page.getByLabel('Search products').fill(name);
  await page.getByTestId('manual-product-result').filter({ hasText: name }).first().click();
}

test('New order (Fix 166: no step strip): the reason line names the first missing thing, Create marks that field and saves nothing', async ({ page }) => {
  test.setTimeout(120_000);
  const creates = await openNewOrder(page, 390, 800);
  await clearDraftStorage(page);
  await expect(page.getByTestId('f96-strip')).toHaveCount(0);
  await expect(page.getByTestId('f96-bar-why')).toHaveText('Order source is missing (+3 more)');
  expect(await orangeCount(page, '[data-testid="new-order-form"]'), 'no orange while it cannot be created').toBe(0);
  await page.screenshot({ path: `${SHOTS}/new-order-390-top.png` });

  // A tap on the grey button: nothing sent, the first missing field is marked and comes into view.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  // Playwright treats aria-disabled as "not enabled"; a finger can still tap it.
  await page.getByTestId('f96-bar-create').click({ force: true });
  await expect(page.locator('#n66-field-source')).toHaveClass(/n66-missing/);
  await expect.poll(async () => (await page.locator('#n66-field-source').boundingBox())?.y ?? 9999).toBeLessThan(600);
  expect(creates.length).toBe(0);

  await page.getByRole('button', { name: 'WhatsApp' }).click();
  await page.locator('#manual-order-name').fill('E2E F96 Buyer');
  await expect(page.locator('#n66-field-source')).not.toHaveClass(/n66-missing/);
  await expect(page.getByTestId('f96-bar-why')).toHaveText('Add at least 1 item (+1 more)');
  await addByTyping(page, 'F96 Gentle Cleanser');
  await expect(page.getByTestId('f96-bar-why')).toHaveText('Address is missing');
  await page.locator('#manual-order-address').fill('House 96, Road 9');
  await expect(page.getByTestId('f96-bar-why')).toHaveCount(0);
  expect(await orangeCount(page, '[data-testid="new-order-form"]'), 'Create order is the one orange thing').toBe(1);
  await page.locator('#f96-sec-payment').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/new-order-390-payment.png` });
  await noSideScroll(page);
  await clearDraftStorage(page);
});

test('New order payload: the same keys and the line price shown; the total is the sum of the lines plus delivery', async ({ page }) => {
  test.setTimeout(120_000);
  const creates = await openNewOrder(page, 1280, 900);
  await clearDraftStorage(page);
  await page.getByRole('button', { name: 'WhatsApp' }).click();
  await page.locator('#manual-order-name').fill('E2E F96 Payload');
  await page.locator('#manual-order-phone').fill('01799009696');
  await page.locator('#manual-order-address').fill('House 96');
  await addByTyping(page, 'F96 Gentle Cleanser');
  await page.getByLabel('Increase quantity').click();
  const lineTotal = Number((await page.getByTestId('new-order-line-total').innerText()).replace(/[^\d.]/g, ''));
  const fee = Number(await page.locator('#manual-order-fee').inputValue());
  const total = Number((await page.getByTestId('new-order-total').innerText()).replace(/[^\d.]/g, ''));
  expect(lineTotal).toBe(PRICE.cleanser * 2);
  expect(total).toBe(lineTotal + fee);

  await page.getByTestId('nord-create').click();
  await expect.poll(() => creates.length).toBe(1);
  const body = creates[0];
  // Exactly the keys the screen sent before Fix 96 (lib/orders.ts adminCreateOrder, unchanged).
  expect(Object.keys(body).sort()).toEqual(
    [
      'p_address_line', 'p_admin_note', 'p_allow_negative_stock', 'p_alt_phone', 'p_collect_mode', 'p_delivery_fee', 'p_delivery_zone',
      'p_discount_note', 'p_discount_reason', 'p_district', 'p_division', 'p_full_name', 'p_items', 'p_linked_customer_id',
      'p_mark_delivered', 'p_order_discount', 'p_paid_amount', 'p_paid_method', 'p_paid_trx_id', 'p_phone', 'p_source', 'p_thana',
    ].sort()
  );
  const items = body.p_items as { product_id: string; quantity: number; sold_price: number | null }[];
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ product_id: ID.cleanser, quantity: 2, sold_price: PRICE.cleanser });
  expect(body.p_delivery_fee).toBe(fee);
  // Saved: the draft is gone.
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), draftKey()), { timeout: 5_000 }).toBeNull();
});

test('Phone search sheet: full screen, results and Done above the keyboard, stays open while adding', async ({ page }) => {
  test.setTimeout(120_000);
  await openNewOrder(page, 390, 800, 'dark');
  await clearDraftStorage(page);
  await page.getByLabel('Search products').click();
  const sheet = page.getByTestId('f96-search-sheet');
  await expect(sheet).toBeVisible();
  await page.getByLabel('Search product name').fill('F96');
  await expect(sheet.getByTestId('manual-product-result')).toHaveCount(2);
  // The keyboard takes the bottom of the screen: the sheet follows the visible height.
  await page.setViewportSize({ width: 390, height: 450 });
  await page.waitForTimeout(400);
  const done = sheet.getByTestId('f96-sheet-done');
  const doneBox = await done.boundingBox();
  const listBox = await sheet.getByTestId('f96-sheet-list').boundingBox();
  expect(doneBox && doneBox.y + doneBox.height).toBeLessThanOrEqual(450);
  expect(listBox && listBox.y).toBeLessThan(200);
  await page.screenshot({ path: `${SHOTS}/new-order-390-sheet-keyboard.png` });

  await sheet.getByTestId('manual-product-result').filter({ hasText: 'F96 Gentle Cleanser' }).click();
  await sheet.getByTestId('manual-product-result').filter({ hasText: 'F96 Rose Toner' }).click();
  await sheet.getByTestId('manual-product-result').filter({ hasText: 'F96 Gentle Cleanser' }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('manual-product-result').filter({ hasText: 'F96 Gentle Cleanser' }).getByTestId('f96-added')).toHaveText('Added x2');
  await expect(done).toHaveText('Done (2 items)');
  await done.click();
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByTestId('new-order-line')).toHaveCount(2);
  await expect(page.getByTestId('new-order-line').filter({ hasText: 'F96 Rose Toner' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/new-order-390-bar.png` });
  await clearDraftStorage(page);
});

test('Computer: two columns (Customer left, Items right) and the summary card; 1440 too', async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [1280, 1440]) {
    await openNewOrder(page, width, 900, width === 1280 ? 'dark' : 'light');
    await clearDraftStorage(page);
    const customer = await page.getByTestId('nord-card-customer').boundingBox();
    const items = await page.getByTestId('nord-card-items').boundingBox();
    const summary = await page.getByTestId('f96-summary').boundingBox();
    expect(customer && items && customer.x < items.x).toBe(true);
    // The summary sticks at the top of the right column once it is reached (it
    // never covers the payment fields); its Create order is one scroll away.
    await page.getByTestId('f96-summary').scrollIntoViewIfNeeded();
    expect(summary !== null).toBe(true);
    await expect(page.getByTestId('f96-summary').getByTestId('nord-create')).toBeInViewport();
    await expect(page.getByTestId('f96-bar')).toHaveCount(0);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/new-order-${width}.png` });
  }
});

test('Draft: put back by itself with today\'s price (no typed price), Discard draft clears it; an empty form saves none', async ({ page }) => {
  test.setTimeout(150_000);
  await openNewOrder(page, 390, 844);
  await clearDraftStorage(page);
  // An empty form saves no draft.
  await page.waitForTimeout(1500);
  expect(await page.evaluate((k) => localStorage.getItem(k), draftKey())).toBeNull();

  await page.locator('#manual-order-name').fill('E2E F96 Draft');
  await addByTyping(page, 'F96 Gentle Cleanser');
  // A typed price is not kept.
  await page.getByTestId('new-order-line').locator('.manual-order-line__price-input').fill('777');
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), draftKey()), { timeout: 5_000 }).toContain('E2E F96 Draft');
  const saved = (await page.evaluate((k) => localStorage.getItem(k), draftKey())) ?? '';
  expect(saved).not.toContain('777');

  await page.reload();
  const banner = page.getByTestId('new-order-draft-bar');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText('Draft restored.');
  await expect(banner).toContainText('Custom prices were not restored. Please check the prices.');
  await expect(page.locator('#manual-order-name')).toHaveValue('E2E F96 Draft');
  await expect(page.getByTestId('new-order-line')).toHaveCount(1);
  await expect(page.getByTestId('new-order-line').locator('.manual-order-line__price-input')).toHaveValue(String(PRICE.cleanser));
  await page.screenshot({ path: `${SHOTS}/new-order-390-draft.png` });

  await banner.getByRole('button', { name: 'Discard draft' }).click();
  await expect(page.getByTestId('new-order-draft-bar')).toHaveCount(0);
  await expect(page.locator('#manual-order-name')).toHaveValue('');
  await expect(page.getByTestId('new-order-line')).toHaveCount(0);
  await page.waitForTimeout(1200);
  expect(await page.evaluate((k) => localStorage.getItem(k), draftKey())).toBeNull();
});

/* ------------------------------------------------------ remember my place */

test('Inventory lots: search, filter and scroll are back after opening a lot and going Back', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 700 });
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=inventory');
  const links = page.getByTestId('inv-lot-link');
  await expect(links.first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('inv-filter-all').click();
  await page.getByPlaceholder('Search lot, supplier or product').fill('L-');
  await expect(links.first()).toBeVisible();
  const count = await links.count();
  test.skip(count < 6, 'Too few lots to scroll.');
  await links.nth(Math.min(count - 1, 8)).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(100);
  await links.nth(Math.min(count - 1, 8)).click();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(links.first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByPlaceholder('Search lot, supplier or product')).toHaveValue('L-');
  await expect(page.getByTestId('inv-filter-all')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeGreaterThan(before - 6);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThanOrEqual(6);
});
