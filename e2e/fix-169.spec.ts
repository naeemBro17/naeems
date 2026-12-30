import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 169: Edit order in New order's design, the tidier "Careful actions" on
// the order page, and "Where your orders go" on the owner's Home. Every write
// is answered or blocked by the test (a real write fails it), and the orders
// shown are made up here (sample names only), so the pictures in
// reports/fix-169-screens can be committed. The map's numbers are made up
// too: only the map card is photographed, never the rest of Home (money).

const SHOTS = 'reports/fix-169-screens';
test.use({ actionTimeout: 20_000, serviceWorkers: 'block' });

let admin: TestSession | null = null;
const realWrites: string[] = [];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  if (E2E_ADMIN_EMAIL && E2E_ADMIN_PASSWORD) admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.beforeEach(() => {
  test.skip(!admin, 'Needs the admin test account in .env.e2e.');
  realWrites.splice(0);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(realWrites, 'no real write was sent').toEqual([]);
});

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  headers: { 'Access-Control-Allow-Origin': '*' },
  body: JSON.stringify(body),
});

/** Blocks every write (a write fails the test). Registered first, so the
 *  test's own answers (added later) win. */
async function blockWrites(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill(json({ message: 'blocked by the test' }, 500));
  });
  const writes = /(^|_)(save|set|create|delete|add|mark|cancel|move|apply|edit|book|merge|rename|upsert|update|remove|record|undo|restore|confirm|approve|reject|lock|unlock|import|send|take|give|use|pay)(_|$)/;
  await page.route(/\/rest\/v1\/rpc\/[a-z_0-9]+/, (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.replace('/rest/v1/rpc/', '');
    if (!writes.test(name) || /^(admin_delete_lock_until|money_lot_payments|owner_use_can)$/.test(name)) return route.fallback();
    realWrites.push(path);
    return route.fulfill(json({ message: 'blocked by the test' }, 500));
  });
  await page.route(/\/functions\/v1\//, (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return route.fulfill(json({}));
  });
}

async function openAt(page: Page, path: string, width: number, theme: 'dark' | 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  if (admin) await useSessionInPage(page, admin);
  await page.goto(path);
}

async function sideScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/* ------------------------------------------------------------ sample data */

const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number, hours = 0) => new Date(NOW - days * DAY - hours * 3_600_000).toISOString();
let seq = 0;
const uid = () => `00000000-0000-4000-8169-${String(++seq).padStart(12, '0')}`;

type Row = Record<string, unknown>;

function sampleOrder(number: number, patch: Row): Row {
  return {
    id: uid(),
    order_number: `NM-1${String(number).padStart(4, '0')}`,
    customer_id: null,
    source: 'facebook',
    customer_name: 'Sample Customer',
    customer_phone: `017000000${String(number % 100).padStart(2, '0')}`,
    division: 'Dhaka',
    district: 'Dhaka',
    thana: 'Mirpur',
    address_line: 'House 1, Road 2',
    delivery_zone: 'inside_dhaka',
    delivery_fee: 130,
    subtotal: 3000,
    discount: 0,
    discount_reason: null,
    discount_note: null,
    list_value: 3000,
    free_value: 0,
    promo_code: null,
    total: 3130,
    payment_method: 'cod',
    bkash_trx_id: null,
    bkash_sender: null,
    payment_status: 'unpaid',
    status: 'confirmed',
    tracking_number: null,
    customer_note: null,
    admin_note: null,
    steadfast_consignment_id: null,
    steadfast_tracking_code: null,
    steadfast_tracking_link: null,
    steadfast_status: null,
    steadfast_status_updated_at: null,
    alt_phone: null,
    courier_note: null,
    admin_customer_id: null,
    steadfast_cod_amount: null,
    steadfast_outdated: [],
    collect_mode: 'cod',
    advance_discount: 0,
    advance_discount_type: null,
    advance_discount_value: null,
    note_to_customer: null,
    note_to_customer_at: null,
    note_to_customer_seen_at: null,
    return_delivery_paid: 0,
    created_at: ago(1, 1),
    updated_at: ago(1, 1),
    ...patch,
  };
}

function sampleItem(order: Row, name: string, qty: number, price: number, patch: Row = {}): Row {
  return {
    id: uid(),
    order_id: order.id,
    product_id: null,
    variant_id: null,
    product_name: name,
    variant_label: null,
    image_url: null,
    list_price: price,
    unit_price: price,
    quantity: qty,
    line_total: qty * price,
    reason: null,
    reason_note: null,
    sold_unit: null,
    bundle_id: null,
    bundle_name: null,
    ...patch,
  };
}

interface Sample {
  orders: Row[];
  items: Map<string, Row[]>;
}

function sample(): { s: Sample; plain: Row; filled: Row; many: Row; shipped: Row } {
  seq = 0;
  const s: Sample = { orders: [], items: new Map() };
  const add = (o: Row, items: Row[]) => {
    s.orders.push(o);
    s.items.set(String(o.id), items);
    return o;
  };
  const plain = sampleOrder(41, {});
  add(plain, [sampleItem(plain, 'Sample Foaming Cleanser 236 ml', 1, 1800), sampleItem(plain, 'Sample Moisturising Lotion 50 ml', 1, 1200)]);
  const filled = sampleOrder(42, { alt_phone: '01800000042', courier_note: 'Call before delivery' });
  add(filled, [sampleItem(filled, 'Sample Foaming Cleanser 236 ml', 1, 3000)]);
  const many = sampleOrder(43, {
    customer_name: 'Sample Customer With A Very Long Name For The Edit Page',
    address_line: 'House 12, Road 5, Block C, Section 10, Near The Big Sample Mosque And The Sample Market Opposite Of The Sample School Gate',
    subtotal: 12500,
    total: 12630,
  });
  add(many, [
    ...[1, 2, 3, 4].map((n) => sampleItem(many, `Sample Very Long Product Name Number ${n} With Extra Words, Hydrating Gel Cream 250 ml`, 1, 2500)),
    sampleItem(many, 'Sample Body Wash Sold In Loose Millilitres', 100, 25, { sold_unit: 'ml', list_price: 25 }),
  ]);
  const shipped = sampleOrder(44, { status: 'shipped', steadfast_consignment_id: '000000044', steadfast_tracking_code: 'SAMPLECODE', steadfast_status: 'in_review' });
  add(shipped, [sampleItem(shipped, 'Sample Foaming Cleanser 236 ml', 1, 3000)]);
  return { s, plain, filled, many, shipped };
}

/** Answers the reads of the sample orders; everything else reads the live
 *  shop (read only). */
async function serveSample(page: Page, s: Sample): Promise<void> {
  const byId = new Map(s.orders.map((o) => [String(o.id), o]));
  const eq = (url: URL, key: string): string | null => {
    const v = url.searchParams.get(key);
    return v && v.startsWith('eq.') ? v.slice(3) : null;
  };
  const one = (route: Route, row: Row | null) => {
    const accept = route.request().headers()['accept'] ?? '';
    if (accept.includes('vnd.pgrst.object')) {
      return route.fulfill(row ? json(row) : json({ code: 'PGRST116', message: 'no rows', details: null, hint: null }, 406));
    }
    return route.fulfill(json(row ? [row] : []));
  };
  await page.route(/\/rest\/v1\/(orders|order_items|order_status_history|order_private_notes|order_history_private|order_payments|order_invoice_prints|order_item_lots|stock_shortfalls|order_courier_costs)\?/, (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop() ?? '';
    if (table === 'orders') {
      const id = eq(url, 'id');
      const number = eq(url, 'order_number');
      if (id) return byId.has(id) ? one(route, byId.get(id) ?? null) : route.fallback();
      if (number) {
        const found = s.orders.find((o) => o.order_number === number) ?? null;
        return found ? one(route, found) : route.fallback();
      }
      return route.fallback();
    }
    const orderId = eq(url, 'order_id');
    if (!orderId || !byId.has(orderId)) return route.fallback();
    if (table === 'order_items') return route.fulfill(json(s.items.get(orderId) ?? []));
    if (table === 'order_status_history') {
      const o = byId.get(orderId) as Row;
      return route.fulfill(json([{ id: uid(), order_id: orderId, old_status: null, new_status: 'pending', changed_by: null, changed_by_username: 'naeem', changed_at: o.created_at, note: null }]));
    }
    if (table === 'order_private_notes' || table === 'order_courier_costs' || table === 'order_invoice_prints') return one(route, null);
    return route.fulfill(json([]));
  });
  await page.route(/\/rest\/v1\/rpc\/(order_latest_tracking_steps|admin_order_whatsapp_phone|order_profit|money_courier_bill_status|store_wallet_for_order)(\?|$)/, (route: Route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (name === 'order_latest_tracking_steps') return route.fulfill(json([]));
    return route.fulfill(json(null));
  });
}

async function openEdit(page: Page, number: string, width: number, theme: 'dark' | 'light'): Promise<void> {
  await openAt(page, `/admin/orders/${number}/edit`, width, theme);
  await expect(page.getByTestId('edit-order-sheet')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('edit-order-item').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
}

/** The visible "Save changes" buttons (top bar, under the totals, phone bar). */
async function visibleSaves(page: Page): Promise<number> {
  return page.getByRole('button', { name: 'Save changes' }).filter({ visible: true }).count();
}

/* ---------------------------------------------------- A. Edit order */

test('Edit order: no sideways scroll and exactly one Save changes at every width, light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  const { s, plain, many } = sample();
  await blockWrites(page);
  await serveSample(page, s);
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1920, 1366, 1100, 768, 390, 360]) {
      for (const order of [plain, many]) {
        await openEdit(page, String(order.order_number), width, theme);
        expect(await sideScroll(page), `no sideways scroll at ${width} (${theme})`).toBeLessThanOrEqual(0);
        expect(await visibleSaves(page), `one Save changes at ${width} (${theme})`).toBe(1);
        // The totals are shown once.
        await expect(page.getByTestId('edit-order-total')).toHaveCount(1);
        if (width < 768) {
          await expect(page.getByTestId('edit-order-dock')).toBeVisible();
          await expect(page.getByTestId('edit-order-dock')).toContainText(order === plain ? /৳\s?3,130/ : /৳\s?12,630/);
        }
        const name = order === plain ? 'edit' : 'edit-many';
        await page.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}.png`, fullPage: true });
      }
    }
  }
});

test('Edit order: a changed quantity, a courier note and a payment send the same calls as before', async ({ page }) => {
  test.setTimeout(120_000);
  const { s, plain } = sample();
  await blockWrites(page);
  await serveSample(page, s);
  const calls: { name: string; body: Row }[] = [];
  await page.route(/\/rest\/v1\/rpc\/(admin_edit_order|admin_add_order_payment)(\?|$)/, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    calls.push({ name, body: route.request().postDataJSON() as Row });
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  await openEdit(page, String(plain.order_number), 390, 'light');
  const form = page.getByTestId('edit-order-sheet');
  await form.getByRole('button', { name: 'Increase quantity of Sample Foaming Cleanser 236 ml' }).click();
  await expect(form.getByTestId('edit-order-qty').first()).toHaveText('2');
  // The box opens from its link (it was empty).
  await expect(form.getByLabel('Note for the courier (optional)')).toHaveCount(0);
  await form.getByTestId('edit-order-add-courier-note').click();
  await form.getByLabel('Note for the courier (optional)').fill('  Call before delivery  ');
  await form.getByLabel('Paid now (৳)').fill('500');
  await form.getByRole('group', { name: 'How was it paid' }).getByRole('button', { name: /bkash/i }).click();
  await form.getByLabel('TrxID (optional)').fill('SAMPLE1');
  await expect(page.getByTestId('edit-order-dock')).toContainText(/৳\s?4,930/);
  await page.getByRole('button', { name: 'Save changes' }).filter({ visible: true }).click();
  await expect.poll(() => calls.length).toBe(2);
  const items = s.items.get(String(plain.id)) as Row[];
  expect(calls[0]).toEqual({
    name: 'admin_edit_order',
    body: {
      p_order_id: plain.id,
      p_changes: { courier_note: 'Call before delivery', items: [{ id: items[0].id, quantity: 2 }, { id: items[1].id, quantity: 1 }] },
    },
  });
  expect(calls[1]).toEqual({
    name: 'admin_add_order_payment',
    body: { p_order_id: plain.id, p_amount: 500, p_method: 'bkash', p_trx_id: 'SAMPLE1', p_paid_at: null, p_note: null, p_kind: 'payment' },
  });
});

test('Edit order: an order with a second phone and a courier note shows both boxes open', async ({ page }) => {
  const { s, filled, plain } = sample();
  await blockWrites(page);
  await serveSample(page, s);
  await openEdit(page, String(filled.order_number), 390, 'light');
  const form = page.getByTestId('edit-order-sheet');
  await expect(form.getByLabel('Another phone (optional)')).toHaveValue('01800000042');
  await expect(form.getByLabel('Note for the courier (optional)')).toHaveValue('Call before delivery');
  await expect(form.getByTestId('edit-order-add-phone')).toHaveCount(0);
  await expect(form.getByTestId('edit-order-add-courier-note')).toHaveCount(0);
  // An empty order shows the two small links instead.
  await openEdit(page, String(plain.order_number), 390, 'light');
  await expect(page.getByTestId('edit-order-add-phone')).toBeVisible();
  await expect(page.getByTestId('edit-order-add-courier-note')).toBeVisible();
  await expect(page.getByLabel('Another phone (optional)')).toHaveCount(0);
});

/* ------------------------------------------------ B. Careful actions */

test('Order page: Careful actions are real buttons of one size, only Cancel, Returned and Delete red, no "…"', async ({ page }) => {
  test.setTimeout(120_000);
  const { s, shipped } = sample();
  await blockWrites(page);
  await serveSample(page, s);
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1366]) {
      await openAt(page, `/admin/orders/${String(shipped.order_number)}`, width, theme);
      await expect(page.getByTestId('order-step-label')).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState('networkidle');
      await page.getByTestId('careful-toggle').click();
      const box = page.getByTestId('careful-actions');
      await expect(box).toBeVisible();
      const buttons = box.getByRole('button');
      const texts = await buttons.allInnerTexts();
      expect(texts.length).toBeGreaterThanOrEqual(3);
      for (const t of texts) expect(t, 'no "…" after the words').not.toMatch(/…|\.\.\./);
      const looks = await buttons.evaluateAll((els) =>
        els.map((el) => ({ key: el.getAttribute('data-testid'), h: Math.round(el.getBoundingClientRect().height), bg: getComputedStyle(el).backgroundColor }))
      );
      expect(new Set(looks.map((l) => l.h)).size, 'one height').toBe(1);
      const red = looks.filter((l) => /careful-(cancel|return|delete)/.test(String(l.key)));
      const calm = looks.filter((l) => !/careful-(cancel|return|delete)/.test(String(l.key)));
      expect(red.length).toBeGreaterThan(0);
      for (const r of red) for (const c of calm) expect(r.bg, `${r.key} differs from ${c.key}`).not.toBe(c.bg);
      // The old pink box is gone: the list has no background of its own.
      expect(await box.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      await box.screenshot({ path: `${SHOTS}/careful-${width}-${theme}.png` });
      // The same confirmation as before opens (nothing is sent).
      await page.getByTestId('careful-return').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
    }
  }
});

/* ---------------------------------------------- C. Where your orders go */

const COUNTS = {
  districts: [
    { district: 'Dhaka', orders: 40 },
    { district: 'Chattogram', orders: 12 },
    { district: 'Comilla', orders: 3 },
    { district: 'Cumilla', orders: 2 },
    { district: 'Sylhet', orders: 6 },
  ],
  missing: 5,
};
const MISSING = [
  { key: 'p:1700000051', name: 'Sample Customer A', phone: '01700000051', orders: 3, numbers: ['NM-10051', 'NM-10050', 'NM-10049'], guess: 'Gazipur' },
  { key: 'n:sample customer b', name: 'Sample Customer B', phone: '', orders: 2, numbers: ['NM-10048', 'NM-10047'], guess: null },
];

async function openHome(page: Page, width: number, theme: 'dark' | 'light'): Promise<void> {
  await openAt(page, '/admin', width, theme);
  await expect(page.getByTestId('dashboard')).toBeVisible({ timeout: 30_000 });
}

test('Home: the map shows the counts, a tap shows the number, and saving a district sends the right key', async ({ page }) => {
  test.setTimeout(180_000);
  await blockWrites(page);
  const saved: Row[] = [];
  let counts: typeof COUNTS = COUNTS;
  await page.route(/\/rest\/v1\/rpc\/admin_order_map(\?|$)/, (route) => route.fulfill(json(counts)));
  await page.route(/\/rest\/v1\/rpc\/admin_order_map_missing(\?|$)/, (route) => route.fulfill(json(MISSING)));
  await page.route(/\/rest\/v1\/rpc\/admin_set_order_map_place(\?|$)/, (route) => {
    saved.push(route.request().postDataJSON() as Row);
    counts = { districts: [...COUNTS.districts, { district: 'Gazipur', orders: 3 }], missing: 2 };
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [390, 1366]) {
      await openHome(page, width, theme);
      counts = COUNTS;
      const map = page.getByTestId('order-map');
      await expect(map).toBeVisible({ timeout: 30_000 });
      expect(await sideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      // Comilla + Cumilla are one district: four lit.
      await expect(page.getByTestId('order-map-lit')).toHaveText('4 of 64 districts');
      await expect(page.getByTestId('order-map-line')).toContainText('Dhaka');
      await expect(page.getByTestId('order-map-line')).toContainText('Most orders');
      await map.getByRole('button', { name: /^Cumilla, 5 orders$/ }).click();
      await expect(page.getByTestId('order-map-line')).toContainText('Cumilla');
      await expect(page.getByTestId('order-map-line')).toContainText('5 orders');
      await map.getByRole('button', { name: /^Rangpur, 0 orders$/ }).click();
      await expect(page.getByTestId('order-map-line')).toContainText('No orders yet');
      await map.scrollIntoViewIfNeeded();
      await map.screenshot({ path: `${SHOTS}/map-${width}-${theme}.png` });
    }
  }
  await openHome(page, 390, 'light');
  await expect(page.getByTestId('order-map')).toContainText('5 orders have no address.');
  await page.getByTestId('order-map-list').click();
  const sheet = page.getByTestId('order-map-missing');
  await expect(sheet.getByTestId('order-map-missing-row')).toHaveCount(2);
  // The guess is chosen already; the customer without one must pick.
  const first = sheet.getByTestId('order-map-missing-row').first();
  await expect(first.getByRole('combobox')).toHaveValue('Gazipur');
  await expect(sheet.getByTestId('order-map-missing-row').nth(1).getByRole('button', { name: 'Save' })).toBeDisabled();
  await sheet.screenshot({ path: `${SHOTS}/map-list-390-light.png` });
  await first.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toEqual({ p_key: 'p:1700000051', p_district: 'Gazipur' });
  await expect(sheet.getByTestId('order-map-missing-row')).toHaveCount(1);
  await expect(page.getByTestId('order-map-lit')).toHaveText('5 of 64 districts');
});

test('Home: no map card at all before migration-102 is run (PGRST202)', async ({ page }) => {
  await blockWrites(page);
  let asked = 0;
  await page.route(/\/rest\/v1\/rpc\/admin_order_map(\?|$)/, (route) => {
    asked += 1;
    return route.fulfill(json({ code: 'PGRST202', message: 'Could not find the function public.admin_order_map', details: null, hint: null }, 404));
  });
  await openHome(page, 390, 'light');
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('order-map')).toHaveCount(0);
});

/* ------------------------------------------------------- the database */

test('Database: migration-102 twice; the map adds up, refuses others, and never changes an order (rolled back)', async () => {
  test.skip(!supabaseCli() || !E2E_EMAIL, 'Needs the Supabase command line and the test customer.');
  test.setTimeout(180_000);
  const migration = readFileSync('supabase/migration-102-fix169-order-map.sql', 'utf8').replace(/^SELECT 'Fix 169 update done' AS result;$/m, '');
  const script = readFileSync('e2e/sql/fix-169.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok);
  expect(failed, JSON.stringify(failed, null, 1)).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(20);
});
