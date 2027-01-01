import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';

// Fix 167: the Orders list, the order page, the courier note, the Home
// tiles and menus, the photo tiles and the tidier shop. Every write is
// answered or blocked by the test (a real write fails it), and the orders,
// payments and customers shown are made up here: sample names only, so the
// pictures in reports/fix-167-screens can be committed.

const SHOTS = 'reports/fix-167-screens';
test.use({ actionTimeout: 20_000, serviceWorkers: 'block' });

let admin: TestSession | null = null;
const realWrites: string[] = [];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  if (E2E_ADMIN_EMAIL && E2E_ADMIN_PASSWORD) admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.beforeEach(({}, testInfo) => {
  if (!testInfo.title.startsWith('Shop')) test.skip(!admin, 'Needs the admin test account in .env.e2e.');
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
  await page.route(/\/storage\/v1\/object\/(?!public)/, (route: Route) => {
    if (route.request().method() === 'GET' || route.request().method() === 'HEAD') return route.fallback();
    realWrites.push(`${route.request().method()} storage`);
    return route.fulfill(json({ message: 'blocked by the test' }, 500));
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
  await page.clock.setFixedTime(NOW);
  if (admin) await useSessionInPage(page, admin);
  await page.goto(path);
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* only this visit */
    }
  }, theme);
}

async function noSideScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** How many orange (brand) buttons are visible in `scope`. */
async function orangeButtons(page: Page, scope: string): Promise<number> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return -1;
    const isOrange = (c: string) => {
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
      if (!m) return false;
      const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
      return r > 220 && g > 70 && g < 140 && b < 90;
    };
    const all = [...root.querySelectorAll('button, a')].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && isOrange(getComputedStyle(el).backgroundColor);
    });
    // The phone dock and the computer's top bar hold the same main action;
    // only one of the two is ever visible.
    return all.length;
  }, scope);
}

/* ------------------------------------------------------------ sample data */

const DAY = 86_400_000;
// Fix 178: the list shows one month, and the sample spans a week, so on the
// 1st–6th of a month part of it fell in last month. "Now" is the 15th of last
// month, 2 pm in Dhaka, in the sample and in the browser (openAt); in the
// past, so the test login is never seen as expired.
const NOW = (() => {
  const today = new Date();
  return Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 15, 8, 0, 0);
})();
const ago = (days: number, hours = 0) => new Date(NOW - days * DAY - hours * 3_600_000).toISOString();
let seq = 0;
const uid = () => `00000000-0000-4000-8167-${String(++seq).padStart(12, '0')}`;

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
    delivery_fee: 0,
    subtotal: 2300,
    discount: 0,
    discount_reason: null,
    discount_note: null,
    list_value: 2300,
    free_value: 0,
    promo_code: null,
    total: 2300,
    payment_method: 'cod',
    bkash_trx_id: null,
    bkash_sender: null,
    payment_status: 'unpaid',
    status: 'pending',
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
    created_at: ago(0, 1),
    updated_at: ago(0, 1),
    ...patch,
  };
}

function samplePayment(order: Row, amount: number, method: string, at: string, kind = 'payment'): Row {
  return {
    id: uid(),
    order_id: order.id,
    kind,
    amount,
    method,
    trx_id: method === 'bkash' ? 'SAMPLE123' : null,
    paid_at: at,
    note: null,
    source: 'manual',
    created_by_username: 'naeem',
    updated_by_username: null,
    customer_payment_id: null,
    customer_payments: null,
  };
}

function sampleItem(order: Row, name: string, qty: number, price: number, list = price, reason: string | null = null): Row {
  return {
    id: uid(),
    order_id: order.id,
    product_id: null,
    variant_id: null,
    product_name: name,
    variant_label: null,
    image_url: null,
    list_price: list,
    unit_price: price,
    quantity: qty,
    line_total: qty * price,
    reason,
    reason_note: null,
    sold_unit: null,
    bundle_id: null,
    bundle_name: null,
  };
}

interface Sample {
  orders: Row[];
  payments: Row[];
  items: Map<string, Row[]>;
  history: Map<string, Row[]>;
  prints: Row[];
  events: Map<string, { text: string; at: string }[]>;
}

/** The orders of the list pictures (sample names, as in the mock-up). */
function listSample(): Sample {
  seq = 0;
  const s: Sample = { orders: [], payments: [], items: new Map(), history: new Map(), prints: [], events: new Map() };
  const add = (o: Row) => {
    s.orders.push(o);
    s.items.set(String(o.id), [sampleItem(o, 'Sample Foaming Cleanser 236 ml', 1, Number(o.total))]);
    s.history.set(String(o.id), [
      { id: uid(), order_id: o.id, old_status: null, new_status: 'pending', changed_by: null, changed_by_username: 'naeem', changed_at: o.created_at, note: null },
    ]);
    return o;
  };
  add(sampleOrder(16, { customer_name: 'Sample Customer A', status: 'delivered', total: 2300, created_at: ago(1, 2) }));
  add(sampleOrder(15, { customer_name: 'Sample Customer B', status: 'confirmed', total: 2680, created_at: ago(2, 1) }));
  const c = add(sampleOrder(14, { customer_name: 'Sample Customer C', status: 'confirmed', total: 7530, source: 'whatsapp', created_at: ago(2, 2) }));
  const d = add(sampleOrder(13, { customer_name: 'Sample Customer D', status: 'delivered', total: 7596, source: 'whatsapp', created_at: ago(2, 3) }));
  const d2 = add(sampleOrder(12, { customer_name: 'Sample Customer D', status: 'delivered', total: 2999, source: 'whatsapp', created_at: ago(3, 1) }));
  const w = add(
    sampleOrder(11, {
      customer_name: 'Sample Customer With A Very Long Name For The Row',
      status: 'shipped',
      total: 2730,
      source: 'web',
      steadfast_consignment_id: '000000011',
      created_at: ago(4, 1),
    })
  );
  add(sampleOrder(10, { customer_name: 'Sample Customer E', status: 'confirmed', total: 2399, source: 'whatsapp', collect_mode: 'pay_later', created_at: ago(5, 1) }));
  const f = add(
    sampleOrder(9, { customer_name: 'Sample Customer F', status: 'shipped', total: 5480, source: 'whatsapp', steadfast_consignment_id: '000000009', created_at: ago(6, 1) })
  );
  add(sampleOrder(8, { customer_name: 'Sample Customer G', status: 'pending', total: 1500, source: 'phone', created_at: ago(0, 1) }));
  add(sampleOrder(7, { customer_name: 'Sample Customer H', status: 'cancelled', total: 990, source: 'shop', created_at: ago(6, 3) }));
  s.payments.push(samplePayment(d, 6847, 'bkash', ago(2)));
  s.payments.push(samplePayment(d2, 2999, 'cash', ago(3)));
  s.payments.push(samplePayment(f, 1000, 'bkash', ago(6)));
  for (const o of [c, d, d2, w, f]) s.prints.push({ order_id: o.id, printed_at: ago(1) });
  return s;
}

const newestFirst = (rows: Row[]) => [...rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

/** Answers the reads of the sample orders; everything else reads the live
 *  shop (read only). */
async function serveSample(page: Page, s: Sample, extra: { profit?: Row; fraud?: Row | null } = {}): Promise<void> {
  const byId = new Map(s.orders.map((o) => [String(o.id), o]));
  const idIn = (url: URL, key: string): string | null => {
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
      const id = idIn(url, 'id');
      const number = idIn(url, 'order_number');
      if (id) return byId.has(id) ? one(route, byId.get(id) ?? null) : route.fallback();
      if (number) {
        const found = s.orders.find((o) => o.order_number === number) ?? null;
        return found ? one(route, found) : route.fallback();
      }
      const source = url.searchParams.get('source');
      if (source === 'neq.kaarbar') return route.fulfill(json(newestFirst(s.orders.filter((o) => o.source !== 'kaarbar'))));
      if (source === 'eq.kaarbar') return route.fulfill(json(s.orders.filter((o) => o.source === 'kaarbar')));
      return route.fallback();
    }
    const orderId = idIn(url, 'order_id');
    if (table === 'order_payments') {
      if (orderId) return route.fulfill(json(s.payments.filter((p) => p.order_id === orderId)));
      const src = url.searchParams.get('source') ?? '';
      const kaarbar = src.startsWith('in.');
      return route.fulfill(json(s.payments.filter((p) => (kaarbar ? p.source === 'kaarbar' : p.source !== 'kaarbar'))));
    }
    if (table === 'order_invoice_prints') {
      if (orderId) return one(route, (s.prints.find((p) => p.order_id === orderId) as Row | undefined) ?? null);
      return route.fulfill(json(s.prints));
    }
    if (!orderId || !byId.has(orderId)) return route.fallback();
    if (table === 'order_items') return route.fulfill(json(s.items.get(orderId) ?? []));
    if (table === 'order_status_history') return route.fulfill(json(s.history.get(orderId) ?? []));
    if (table === 'order_private_notes') return one(route, null);
    if (table === 'order_courier_costs') return one(route, null);
    return route.fulfill(json([]));
  });
  await page.route(/\/rest\/v1\/rpc\/(order_latest_tracking_steps|admin_order_whatsapp_phone|order_profit|money_courier_bill_status)(\?|$)/, (route: Route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (name === 'order_latest_tracking_steps') return route.fulfill(json([]));
    if (name === 'order_profit') return route.fulfill(json(extra.profit ?? null));
    return route.fulfill(json(null));
  });
  await page.route(/\/functions\/v1\/steadfast/, (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const body = (route.request().postDataJSON() ?? {}) as { action?: string; orderId?: string };
    if (body.action === 'tracking') {
      const events = s.events.get(String(body.orderId)) ?? [];
      return route.fulfill(json({ ok: true, courierStatus: 'in_review', events, fetchedAt: new Date().toISOString(), rider: null }));
    }
    if (body.action === 'fraud_check') {
      if (extra.fraud === null) return route.fulfill(json({ ok: false }));
      return route.fulfill(
        json({
          ok: true,
          fetchedAt: new Date(NOW - DAY).toISOString(),
          result: {
            phone: '01700000000',
            deliveryRatio: 100,
            cancellationRatio: 0,
            volumeBand: 'high',
            volumeRange: '25+',
            totalReports: 1,
            ...(extra.fraud ?? {}),
          },
        })
      );
    }
    return route.fulfill(json({}));
  });
}

/** A team member with only these permissions (the reads are answered; the
 *  database still checks every real call). */
async function asTeamMember(page: Page, permissions: string[]): Promise<void> {
  const me = (admin as TestSession).userId;
  await page.route(/\/rest\/v1\/profiles\?/, (route: Route) => {
    if (route.request().method() !== 'GET' || !route.request().url().includes(me)) return route.fallback();
    const row = { id: me, role: 'moderator', status: 'approved', full_name: 'Sample Team Member', phone: null, created_at: '2026-01-01T00:00:00Z' };
    const accept = route.request().headers()['accept'] ?? '';
    return route.fulfill(json(accept.includes('vnd.pgrst.object') ? row : [row]));
  });
  await page.route(/\/rest\/v1\/staff_members\?/, (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const row = { id: me, username: 'sample_team', full_name: 'Sample Team Member', phone: null, permissions, is_disabled: false };
    const accept = route.request().headers()['accept'] ?? '';
    return route.fulfill(json(accept.includes('vnd.pgrst.object') ? row : [row]));
  });
}

async function openOrders(page: Page, width: number, theme: 'dark' | 'light', query = ''): Promise<void> {
  await openAt(page, `/admin?tab=orders${query}`, width, theme);
  await expect(page.getByTestId('order-row').first()).toBeVisible({ timeout: 30_000 });
}

/* ------------------------------------------------------- Part B: the list */

test('Orders list: days, red marks, printed icon, five chips, Due count, three tiles (phone)', async ({ page }) => {
  test.setTimeout(120_000);
  const s = listSample();
  await blockWrites(page);
  await serveSample(page, s);
  await openOrders(page, 390, 'light');
  const days = page.getByTestId('orders-day');
  // Today (G), Yesterday (A), 2 days ago (B, C, D), 3, 4, 5, 6 days ago.
  await expect(days.first().locator('h2')).toContainText('Today');
  await expect(days.nth(1).locator('h2')).toContainText('Yesterday');
  await expect(days.nth(2).getByTestId('order-row')).toHaveCount(3);
  const row = (name: string) => page.getByTestId('order-row').filter({ hasText: name });
  await expect(row('Sample Customer A').locator('.n67-pay')).toHaveText('Unpaid');
  await expect(row('Sample Customer A').locator('.n67-pay')).toHaveClass(/n67-pay--due/);
  await expect(row('NM-10013').locator('.n67-pay')).toHaveText('৳749 due');
  await expect(row('NM-10013').locator('.n67-pay')).toHaveClass(/n67-pay--due/);
  await expect(row('Sample Customer E').locator('.n67-pay')).toHaveText('Pays later');
  await expect(row('Sample Customer E').locator('.n67-pay')).toHaveClass(/n67-pay--due/);
  await expect(row('Sample Customer B').locator('.n67-pay')).toHaveText('COD');
  await expect(row('Sample Customer B').locator('.n67-pay')).not.toHaveClass(/n67-pay--due/);
  await expect(row('Sample Customer F').locator('.n67-pay')).toHaveText('COD ৳4,480');
  await expect(row('NM-10012').locator('.n67-pay')).toHaveText('Paid');
  await expect(row('Sample Customer H').locator('.n67-pay')).toHaveCount(0);
  // The printer: an icon with the hidden word "Printed".
  await expect(row('Sample Customer C').getByTestId('order-printed-mark')).toBeVisible();
  await expect(row('Sample Customer C').getByTestId('order-printed-mark')).toHaveText('Printed');
  await expect(row('Sample Customer B').getByTestId('order-printed-mark')).toHaveCount(0);
  // Status word and round icon; a long name is cut with "…".
  await expect(row('Sample Customer B').getByTestId('order-status-pill')).toHaveText('Confirmed');
  const cut = await row('Very Long Name').locator('.n67-row__name').evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow);
  expect(cut).toBe('ellipsis');
  // Chips with counts, Confirmed is new.
  const chips = page.getByRole('group', { name: 'Common filters' }).getByRole('button');
  await expect(chips).toHaveText([/^All \d+$/, /^To confirm \d+$/, /^Confirmed \d+$/, /^With courier \d+$/, /^Due \d+$/]);
  await expect(page.getByTestId('orders-month-tiles').locator('p')).toHaveCount(3);
  await expect(page.getByTestId('orders-month-count')).toHaveText('9');
  // The rows stay real links.
  await expect(row('Sample Customer B').getByTestId('order-row-link')).toHaveAttribute('href', '/admin/orders/NM-10015');
  expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${SHOTS}/orders-phone-${theme}.png`, fullPage: true });
  }
});

test('Orders list: the filter sheet works at once, counts the filters and keeps them in the address', async ({ page }) => {
  test.setTimeout(120_000);
  const s = listSample();
  await blockWrites(page);
  await serveSample(page, s);
  await openOrders(page, 390, 'light');
  await expect(page.getByLabel('Filter by status')).toHaveCount(0);
  await page.getByTestId('orders-filter-button').click();
  const sheet = page.getByTestId('orders-filter-sheet');
  await expect(sheet.getByRole('group', { name: 'Status' }).getByRole('button')).toHaveText(['All', 'To confirm', 'Confirmed', 'With courier', 'Delivered', 'Cancelled', 'Returned', 'Due']);
  await expect(sheet.getByRole('group', { name: 'Order from' }).getByRole('button')).toHaveText(['All', 'Web', 'FB', 'WA', 'Phone', 'Shop', 'Family', 'Other', 'Kaarbar']);
  await expect(sheet.getByRole('group', { name: 'Payment' }).getByRole('button')).toHaveText(['All', 'Cash on Delivery', 'bKash', 'Nagad', 'Cash paid', 'Due (pay later)']);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.screenshot({ path: `${SHOTS}/orders-filter-phone-${theme}.png` });
  }
  await sheet.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Confirmed' }).click();
  await expect(page).toHaveURL(/ostatus=confirmed/);
  await expect(page.getByTestId('orders-filter-show')).toHaveText('Show 3 orders');
  await sheet.getByRole('group', { name: 'Order from' }).getByRole('button', { name: 'WA' }).click();
  await expect(page).toHaveURL(/osource=whatsapp/);
  await expect(page.getByTestId('orders-filter-show')).toHaveText('Show 2 orders');
  await sheet.getByRole('group', { name: 'Payment' }).getByRole('button', { name: 'Cash on Delivery' }).click();
  await expect(page.getByTestId('orders-filter-show')).toHaveText('Show 2 orders');
  await page.getByTestId('orders-filter-show').click();
  await expect(page.getByTestId('order-row')).toHaveCount(2);
  await expect(page.getByTestId('orders-filter-button').locator('i')).toHaveText('3');
  // Reload keeps them; Clear removes them.
  await page.reload();
  await expect(page.getByTestId('order-row')).toHaveCount(2, { timeout: 30_000 });
  await page.getByTestId('orders-filter-button').click();
  await page.getByTestId('orders-filter-clear').click();
  await expect(page).not.toHaveURL(/ostatus|osource|opay/);
  await expect(page.getByTestId('orders-filter-show')).toHaveText('Show 10 orders');
});

test('Orders list on a computer: one line per order, the three selects, the ⋮ menu, every width and theme', async ({ page }) => {
  test.setTimeout(300_000);
  const s = listSample();
  await blockWrites(page);
  await serveSample(page, s);
  await openOrders(page, 1720, 'light');
  await expect(page.getByLabel('Filter by status')).toBeVisible();
  await expect(page.getByLabel('Filter by source')).toBeVisible();
  await expect(page.getByLabel('Filter by payment')).toBeVisible();
  await expect(page.getByTestId('orders-filter-button')).toHaveCount(0);
  const row = page.getByTestId('order-row').filter({ hasText: 'Sample Customer B' });
  await expect(row.getByTestId('order-status-pill')).toHaveText('Confirmed');
  await expect(row.getByTestId('order-payment')).toHaveText('COD');
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Update all shipped (2)', 'Print invoices', 'View site', 'Select to delete']);
  await page.keyboard.press('Escape');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${SHOTS}/orders-pc-${theme}.png`, fullPage: true });
  }
  for (const width of [1920, 1366, 1024, 900, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
    const overlap = await page.evaluate(() => {
      const r = document.querySelector('[data-testid="order-row"] .n67-row__open');
      if (!r) return 'no row';
      const kids = [...r.children].map((c) => c.getBoundingClientRect());
      for (let i = 1; i < kids.length; i += 1) if (kids[i].left < kids[i - 1].right - 1 && kids[i].top < kids[i - 1].bottom - 1) return `overlap ${i}`;
      return 'ok';
    });
    expect(overlap, `row parts at ${width}`).toBe('ok');
  }
});

test('Orders list: Select to delete shows tick boxes only on orders that may go; Cancel leaves; never with Print', async ({ page }) => {
  test.setTimeout(120_000);
  const s = listSample();
  await blockWrites(page);
  await serveSample(page, s);
  const deleted: unknown[] = [];
  await page.route(/\/rest\/v1\/rpc\/admin_delete_orders(\?|$)/, (route) => {
    deleted.push(route.request().postDataJSON());
    return route.fulfill(json([{ order_id: s.orders[8].id, deleted: true, reason: null }]));
  });
  await openOrders(page, 390, 'light');
  await expect(page.locator('.admin-order-row__select')).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await page.getByRole('menuitem', { name: 'Select to delete' }).click();
  await expect(page.getByTestId('delete-bar')).toContainText('Tick the orders to delete.');
  // The admin with his Safety Lock closed: only Processing / Confirmed, unbooked.
  const boxes = page.locator('.admin-order-row__select');
  const count = await boxes.count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(s.orders.length);
  await expect(page.getByRole('checkbox', { name: 'Select order NM-10016 for deletion' })).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await expect(page.getByRole('menuitem', { name: 'Print invoices' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Select to delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: 'Select order NM-10008 for deletion' }).check();
  await expect(page.getByRole('button', { name: 'Delete selected (1)' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/orders-delete-mode-phone-light.png` });
  await page.getByTestId('delete-bar').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.admin-order-row__select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete selected (1)' })).toHaveCount(0);
  // Print mode: no delete boxes, and no "Select to delete".
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await page.getByRole('menuitem', { name: 'Print invoices' }).click();
  await expect(page.getByTestId('print-check').first()).toBeVisible();
  await expect(page.locator('.admin-order-row__select')).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await expect(page.getByRole('menuitem', { name: 'Select to delete' })).toHaveCount(0);
  expect(deleted).toEqual([]);
});

test('Orders list: a team member without sales sees one tile, no gap, and no Select to delete without the right', async ({ page }) => {
  test.setTimeout(120_000);
  const s = listSample();
  await blockWrites(page);
  await serveSample(page, s);
  await asTeamMember(page, ['view_orders', 'change_order_status']);
  await openOrders(page, 390, 'light');
  await expect(page.getByTestId('orders-month-tiles')).toHaveClass(/n67-sum--one/);
  await expect(page.getByTestId('orders-month-tiles').locator('p')).toHaveCount(1);
  await expect(page.getByTestId('orders-month-sales')).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions for Orders' }).click();
  await expect(page.getByRole('menuitem', { name: 'Select to delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: `${SHOTS}/orders-team-member-phone-light.png` });
});

/* ---------------------------------------------------- Part C: order page */

interface PageState {
  name: string;
  order: Row;
  items?: Row[];
  payments?: Row[];
  events?: { text: string; at: string }[];
  history?: Row[];
  /** The one orange button expected (null = none). */
  orange: 'Confirm order' | 'Book with Steadfast' | 'Add payment' | null;
}

function pageStates(): PageState[] {
  seq = 100;
  const base = (n: number, patch: Row) => sampleOrder(n, { customer_name: 'Sample Customer', ...patch });
  const states: PageState[] = [];
  const toConfirm = base(21, { status: 'pending' });
  states.push({ name: 'to-confirm', order: toConfirm, orange: 'Confirm order' });
  const confirmed = base(22, { status: 'confirmed', total: 3130, subtotal: 3000, delivery_fee: 130 });
  states.push({ name: 'confirmed', order: confirmed, orange: 'Book with Steadfast' });
  const booked = base(23, {
    status: 'shipped',
    total: 3130,
    subtotal: 3000,
    delivery_fee: 130,
    source: 'whatsapp',
    steadfast_consignment_id: '000000000',
    steadfast_tracking_code: 'SAMPLECODE',
    steadfast_status: 'in_review',
    courier_note: 'Call before delivery',
  });
  states.push({ name: 'booked', order: booked, orange: null });
  const transit = base(24, {
    status: 'shipped',
    total: 3130,
    subtotal: 3000,
    delivery_fee: 130,
    source: 'whatsapp',
    steadfast_consignment_id: '000000001',
    steadfast_status: 'in_review',
    steadfast_tracking_link: 'https://steadfast.com.bd/t/SAMPLE',
    created_at: ago(4, 2),
  });
  states.push({
    name: 'in-transit-advance',
    order: transit,
    items: [sampleItem(transit, 'Sample product one 100 ml', 1, 1800), sampleItem(transit, 'Sample product two 50 ml', 2, 600)],
    payments: [samplePayment(transit, 500, 'bkash', ago(4, 2))],
    events: [
      { text: 'Parcel picked up', at: ago(3) },
      { text: 'Parcel reached the Mirpur hub', at: ago(2) },
    ],
    orange: null,
  });
  const deliveredUnpaid = base(25, { status: 'delivered', total: 2300, list_value: 2499 });
  states.push({
    name: 'delivered-unpaid',
    order: deliveredUnpaid,
    items: [sampleItem(deliveredUnpaid, 'Sample Foaming Cleanser 236 ml', 1, 2300, 2499, 'other')],
    orange: 'Add payment',
  });
  const part = base(26, { status: 'delivered', total: 7596, subtotal: 7596 });
  states.push({ name: 'delivered-part-paid', order: part, payments: [samplePayment(part, 6847, 'bkash', ago(1))], orange: 'Add payment' });
  states.push({ name: 'pays-later', order: base(27, { status: 'confirmed', total: 2399, subtotal: 2399, collect_mode: 'pay_later' }), orange: 'Book with Steadfast' });
  const paid = base(28, { status: 'delivered', total: 2999, subtotal: 2999 });
  states.push({ name: 'paid', order: paid, payments: [samplePayment(paid, 2999, 'cash', ago(1))], orange: null });
  const cancelled = base(29, { status: 'cancelled' });
  states.push({
    name: 'cancelled',
    order: cancelled,
    history: [
      { id: uid(), order_id: cancelled.id, old_status: null, new_status: 'pending', changed_by: null, changed_by_username: 'naeem', changed_at: ago(0, 3), note: null },
      { id: uid(), order_id: cancelled.id, old_status: 'pending', new_status: 'cancelled', changed_by: null, changed_by_username: 'naeem', changed_at: ago(0, 2), note: null },
    ],
    // Fix 171: Reopen is a small plain button in the summary card.
    orange: null,
  });
  states.push({ name: 'returned', order: base(30, { status: 'returned', return_delivery_paid: 80, steadfast_consignment_id: '000000030', steadfast_status: 'cancelled' }), orange: null });
  states.push({ name: 'kaarbar', order: base(31, { status: 'delivered', source: 'kaarbar', address_line: '', thana: '', district: '', division: '', admin_note: 'Sample old bill note\nsecond line' }), orange: 'Add payment' });
  states.push({ name: 'hand-delivered', order: base(32, { status: 'confirmed', source: 'shop', delivery_zone: 'hand_delivered' }), orange: null });
  const five = base(33, {
    status: 'confirmed',
    total: 12500,
    subtotal: 12500,
    address_line: 'House 12, Road 5, Block C, Section 10, Near The Big Sample Mosque And The Sample Market Opposite Of The Sample School Gate Number Three',
    customer_note: 'Please call before coming, the gate is locked after nine.',
  });
  states.push({
    name: 'five-items-long-address',
    order: five,
    items: [1, 2, 3, 4, 5].map((n) => sampleItem(five, `Sample Very Long Product Name Number ${n} With Extra Words, Hydrating Gel Cream 250 ml`, 1, 2500)),
    orange: 'Book with Steadfast',
  });
  return states;
}

function stateSample(states: PageState[]): Sample {
  const s: Sample = { orders: [], payments: [], items: new Map(), history: new Map(), prints: [], events: new Map() };
  for (const st of states) {
    const id = String(st.order.id);
    s.orders.push(st.order);
    s.items.set(id, st.items ?? [sampleItem(st.order, 'Sample Foaming Cleanser 236 ml', 1, Number(st.order.total))]);
    s.payments.push(...(st.payments ?? []));
    s.history.set(
      id,
      st.history ?? [{ id: uid(), order_id: id, old_status: null, new_status: 'pending', changed_by: null, changed_by_username: 'naeem', changed_at: st.order.created_at, note: null }]
    );
    if (st.events) s.events.set(id, st.events);
  }
  return s;
}

const PROFIT = {
  status: 'delivered',
  costed: true,
  items_missing_cost: 0,
  sale: 2300,
  cost: 1000,
  provisional: 0,
  delivery: 0,
  courier: 66,
  courier_known: true,
  courier_kind: 'exact',
  courier_charge: 60,
  cod_fee: 6,
  profit: 1234,
  margin: 53.7,
  counted_at: null,
  filled_adjustments: 0,
  courier_final: true,
  missing_item_ids: [],
};

async function openOrderPage(page: Page, number: string, width: number, theme: 'dark' | 'light'): Promise<void> {
  await openAt(page, `/admin/orders/${number}`, width, theme);
  await expect(page.getByTestId('order-step-label')).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
}

test('Order page: every state, one orange button, profit closed with no word and no amount, invoice buttons, payments once', async ({ page }) => {
  test.setTimeout(600_000);
  const states = pageStates();
  const s = stateSample(states);
  await blockWrites(page);
  await serveSample(page, s, { profit: PROFIT });
  for (const st of states) {
    for (const width of [390, 1366]) {
      await openOrderPage(page, String(st.order.order_number), width, 'light');
      const pageEl = page.getByTestId('admin-order-page');
      // Profit: closed, it says nothing at all.
      const toggle = page.getByTestId('order-profit-toggle');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toHaveAttribute('aria-label', 'More');
      const text = await pageEl.innerText();
      expect(text, `${st.name}: no Profit word while closed`).not.toMatch(/Profit/);
      expect(text, `${st.name}: no profit amount while closed`).not.toContain('1,234');
      // The invoice: three icon-only buttons.
      for (const label of ['Print invoice', 'Download invoice', 'Share invoice']) {
        await expect(page.getByRole('button', { name: label })).toBeVisible();
      }
      await expect(page.getByTestId('invoice-print')).not.toHaveClass(/--main|--primary/);
      // Each payment once.
      const pays = (st.payments ?? []).length;
      await expect(page.getByTestId('payment-row')).toHaveCount(pays);
      // One orange button.
      const orange = await orangeButtons(page, '[data-testid="admin-order-page"]');
      expect(orange, `${st.name} at ${width}: orange buttons`).toBe(st.orange ? 1 : 0);
      expect(await noSideScroll(page), `${st.name} at ${width}: no sideways scroll`).toBeLessThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${SHOTS}/order-${st.name}-${width}-light.png`, fullPage: true });
    }
  }
  // A second opening is closed again; a tap opens today's profit box.
  const first = states[4];
  await openOrderPage(page, String(first.order.order_number), 390, 'light');
  await page.getByTestId('order-profit-toggle').click();
  await expect(page.getByTestId('order-profit')).toBeVisible();
  await expect(page.getByTestId('order-profit-toggle')).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(page.getByTestId('order-profit-toggle')).toHaveAttribute('aria-expanded', 'false', { timeout: 30_000 });
  await expect(page.getByTestId('order-profit')).toBeHidden();
});

test('Order page: the four mock-up states at every width and theme, no sideways scroll', async ({ page }) => {
  test.setTimeout(600_000);
  const states = pageStates();
  const s = stateSample(states);
  await blockWrites(page);
  await serveSample(page, s, { profit: PROFIT });
  const shown = states.filter((st) => st.name === 'delivered-unpaid' || st.name === 'in-transit-advance');
  for (const st of shown) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1920, 1366, 1024, 900, 768, 390, 360]) {
        await openOrderPage(page, String(st.order.order_number), width, theme);
        expect(await noSideScroll(page), `${st.name} at ${width}`).toBeLessThanOrEqual(0);
        if (width === 1920 || width === 390) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: `${SHOTS}/order-${st.name}-${width}-${theme}.png`, fullPage: true });
        }
      }
    }
  }
  // The Steadfast card: logo, ID, the latest update, Track and Check status.
  const transit = shown.find((st) => st.name === 'in-transit-advance') as PageState;
  await openOrderPage(page, String(transit.order.order_number), 390, 'light');
  const sf = page.getByTestId('steadfast-card');
  await expect(sf).toContainText('ID 000000001');
  await expect(page.getByTestId('admin-latest-update')).toBeVisible();
  await expect(sf.getByTestId('steadfast-track')).toHaveText('Track');
  await expect(sf.getByTestId('steadfast-check-status')).toHaveText('Check status');
  await expect(page.getByTestId('fraud-card')).toContainText('25+ parcels');
  await expect(page.getByTestId('fraud-card')).toContainText('Reported 1 time by other merchants');
  await expect(page.getByTestId('courier-collects')).toHaveText(/Courier collects\s*৳2,630/);
  // Careful actions: closed, its small text names what is inside.
  await expect(page.getByTestId('careful-toggle')).toContainText('Mark delivered, return, move or delete');
  await page.getByTestId('careful-toggle').click();
  await expect(page.getByTestId('careful-deliver')).toBeVisible();
});

test('Order page: the courier note before and after booking, its save, and without the permission', async ({ page }) => {
  test.setTimeout(240_000);
  const states = pageStates();
  const s = stateSample(states);
  await blockWrites(page);
  await serveSample(page, s, { profit: PROFIT });
  const saves: Record<string, unknown>[] = [];
  await page.route(/\/rest\/v1\/rpc\/admin_edit_order(\?|$)/, (route) => {
    saves.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  const confirmed = states.find((st) => st.name === 'confirmed') as PageState;
  await openOrderPage(page, String(confirmed.order.order_number), 390, 'light');
  const line = page.getByTestId('order-courier-note');
  await expect(line).toContainText('Steadfast gets it when you book');
  await line.getByRole('button', { name: /Note for the courier/ }).click();
  await line.getByLabel('Note for the courier').fill('  Call before delivery  ');
  // Another line opens; what was typed here stays.
  await page.getByTestId('order-private-note-line').getByRole('button', { name: /Private note/ }).click();
  await expect(line.getByLabel('Note for the courier')).toHaveValue('  Call before delivery  ');
  await line.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toEqual({ p_order_id: confirmed.order.id, p_changes: { courier_note: 'Call before delivery' } });

  // Booked: the line says Steadfast already has the parcel.
  const booked = states.find((st) => st.name === 'booked') as PageState;
  await openOrderPage(page, String(booked.order.order_number), 390, 'light');
  await expect(page.getByTestId('order-courier-note')).toContainText('Steadfast already has this parcel. Change it there too.');
  await expect(page.getByTestId('order-courier-note-text')).toHaveText('Call before delivery');
  // Not on an order that never goes by courier.
  const hand = states.find((st) => st.name === 'hand-delivered') as PageState;
  await openOrderPage(page, String(hand.order.order_number), 390, 'light');
  await expect(page.getByTestId('order-courier-note')).toHaveCount(0);
  await expect(page.getByTestId('steadfast-card')).toHaveCount(0);

  // A team member without "Edit orders": the filled note only, no button.
  await asTeamMember(page, ['view_orders', 'change_order_status']);
  await openOrderPage(page, String(booked.order.order_number), 390, 'light');
  await expect(page.getByTestId('order-courier-note-text')).toHaveText('Call before delivery');
  await expect(page.getByTestId('order-courier-note').getByRole('button')).toHaveCount(0);
  await openOrderPage(page, String(confirmed.order.order_number), 390, 'light');
  await expect(page.getByTestId('order-courier-note')).toHaveCount(0);
  // No costs: no profit card at all.
  await expect(page.getByTestId('order-profit-toggle')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/order-team-member-390-light.png`, fullPage: true });
  expect(saves).toHaveLength(1);
});

/* ------------------------------------------------- Part D: New order note */

async function orderProduct(): Promise<{ id: string; name: string } | null> {
  const token = (admin as TestSession).accessToken;
  const products = await select<{ id: string; name: string; stock_quantity: number | null }[]>(
    token,
    'products_view?select=id,name,stock_quantity&is_active=eq.true&stock_quantity=gt.3&order=updated_at.desc&limit=60'
  );
  const options = await select<{ product_id: string }[]>(token, 'product_variants_view?select=product_id');
  const withOptions = new Set((options.data ?? []).map((o) => o.product_id));
  return (products.data ?? []).find((p) => !withOptions.has(p.id) && p.name.length >= 8 && !/E2E/.test(p.name)) ?? null;
}

async function newOrderWithNote(page: Page, noteFails: boolean): Promise<{ creates: string[]; edits: Record<string, unknown>[]; productId: string; price: number; fee: number }> {
  const product = await orderProduct();
  test.skip(!product, 'No product without options in stock.');
  const creates: string[] = [];
  const edits: Record<string, unknown>[] = [];
  await blockWrites(page);
  await page.route(/\/rest\/v1\/rpc\/admin_create_order_v[23](\?|$)/, (route) => {
    creates.push(route.request().postData() ?? '');
    return route.fulfill(json([{ order_id: '00000000-0000-4000-8167-0000000000aa', order_number: 'NM-F167' }]));
  });
  await page.route(/\/rest\/v1\/rpc\/admin_edit_order(\?|$)/, (route) => {
    edits.push(route.request().postDataJSON() as Record<string, unknown>);
    if (noteFails) return route.fulfill(json({ message: 'sample failure' }, 400));
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  await page.addInitScript(() => {
    try {
      for (const key of Object.keys(localStorage)) if (key.includes('newOrderDraft') || key.includes('new-order-draft')) localStorage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
  });
  await openAt(page, '/admin/orders/new', 1366, 'light');
  await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('group', { name: 'Order source' }).getByRole('button', { name: 'Facebook' }).click();
  await page.locator('#manual-order-name').fill('E2E F167 Sample Customer');
  await page.locator('#manual-order-phone').fill('01799991670');
  await page.locator('#manual-order-address').fill('E2E F167 House 12, Road 5');
  await page.getByLabel('Search products').fill((product as { name: string }).name.slice(0, 18));
  await page.getByTestId('manual-product-result').filter({ hasText: (product as { name: string }).name.slice(0, 18) }).first().click();
  await page.getByRole('button', { name: 'Inside Dhaka' }).click();
  await page.getByTestId('n67-add-courier-note').click();
  await page.getByLabel('Note for the courier').fill('Call before delivery');
  const fee = Number(await page.locator('#manual-order-fee').inputValue());
  const price = Number(await page.locator('.manual-order-line__price-input').inputValue());
  await page.screenshot({ path: `${SHOTS}/new-order-courier-note-1366-light.png` });
  await page.getByTestId('nord-create').click();
  await expect.poll(() => creates.length, { timeout: 20_000 }).toBe(1);
  await expect.poll(() => edits.length, { timeout: 20_000 }).toBe(1);
  return { creates, edits, productId: (product as { id: string }).id, price, fee };
}

test('New order: Create order sends the same arguments; the courier note is saved right after it', async ({ page }) => {
  test.setTimeout(180_000);
  const { creates, edits, productId, price, fee } = await newOrderWithNote(page, false);
  const sent = JSON.parse(creates[0]) as Record<string, unknown>;
  delete sent.p_order_date;
  expect(JSON.stringify(sent)).toBe(
    JSON.stringify({
      p_source: 'facebook',
      p_items: [{ product_id: productId, variant_id: null, quantity: 1, sold_price: price, sold_unit: null, reason: null, reason_note: null }],
      p_full_name: 'E2E F167 Sample Customer',
      p_phone: '01799991670',
      p_division: '',
      p_district: '',
      p_thana: '',
      p_address_line: 'E2E F167 House 12, Road 5',
      p_delivery_zone: 'inside_dhaka',
      p_delivery_fee: fee,
      p_order_discount: 0,
      p_discount_reason: null,
      p_discount_note: null,
      p_linked_customer_id: null,
      p_mark_delivered: false,
      p_admin_note: null,
      p_allow_negative_stock: false,
      p_paid_amount: 0,
      p_paid_method: null,
      p_paid_trx_id: null,
      p_collect_mode: 'cod',
      p_alt_phone: null,
    })
  );
  expect(edits[0]).toEqual({ p_order_id: '00000000-0000-4000-8167-0000000000aa', p_changes: { courier_note: 'Call before delivery' } });
});

test('New order: when only the courier note fails, the order stays and a message says so', async ({ page }) => {
  test.setTimeout(180_000);
  await newOrderWithNote(page, true);
  await expect(page.getByText('Saved, but the courier note was not. Add it on the order page.')).toBeVisible({ timeout: 15_000 });
});

test('New order: no courier note link for Shop, hand delivered or already delivered orders', async ({ page }) => {
  test.setTimeout(120_000);
  await blockWrites(page);
  await openAt(page, '/admin/orders/new', 1366, 'light');
  await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('n67-add-courier-note')).toBeVisible();
  await page.getByRole('group', { name: 'Order source' }).getByRole('button', { name: /Shop/ }).click();
  await expect(page.getByTestId('n67-add-courier-note')).toHaveCount(0);
});

/* ------------------------------------------------------ Part A: Home */

test('Home: tiles show "›"; on a phone the search list and Add entry menu stay inside the screen', async ({ page }) => {
  test.setTimeout(240_000);
  await blockWrites(page);
  // Sample search answers (the customer search finds nothing for this text).
  await page.route(/\/rest\/v1\/rpc\/admin_search_(products|lots)(\?|$)/, (route) => route.fulfill(json([])));
  await page.route(/\/rest\/v1\/rpc\/admin_search_orders(\?|$)/, (route) =>
    route.fulfill(
      json([
        { id: uid(), order_number: 'NM-100161', customer_name: 'Sample Customer With A Long Name', total: 2300, status: 'pending', created_at: ago(0, 1) },
        { id: uid(), order_number: 'NM-100162', customer_name: 'Sample Customer B', total: 7596, status: 'delivered', created_at: ago(1) },
      ])
    )
  );
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [320, 360, 390, 767, 768, 1366]) {
      await openAt(page, '/admin', width, theme);
      await expect(page.getByTestId('dashboard')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('.n66-tw__go').first()).toBeVisible({ timeout: 30_000 });
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      if (width < 768) {
        await expect(page.getByLabel('Search everything')).toHaveAttribute('placeholder', 'Search anything');
        const addButton = page.locator('.n66-row1__add button').first();
        await addButton.click();
        const menu = page.locator('.hd-menu');
        await expect(menu).toBeVisible();
        const box = (await menu.boundingBox()) as { x: number; width: number };
        expect(box.x + box.width, `menu inside the screen at ${width}`).toBeLessThanOrEqual(width - 8);
        expect(box.x).toBeGreaterThanOrEqual(0);
        await page.screenshot({ path: `${SHOTS}/home-add-menu-${width}-${theme}.png` });
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        // The search list: as wide as the page, nothing cut.
        await page.getByLabel('Search everything').fill('zzqx sample');
        const panel = page.getByTestId('universal-search-panel');
        await expect(panel.getByText('NM-100161')).toBeVisible({ timeout: 15_000 });
        const pbox = (await panel.boundingBox()) as { x: number; width: number };
        expect(pbox.x, `search list starts at the margin at ${width}`).toBeLessThanOrEqual(20);
        expect(pbox.x + pbox.width, `search list inside the screen at ${width}`).toBeLessThanOrEqual(width);
        expect(pbox.width, `search list as wide as the page at ${width}`).toBeGreaterThan(width - 40);
        await page.screenshot({ path: `${SHOTS}/home-search-${width}-${theme}.png` });
        const cut = await panel
          .locator('.adm-usearch__title, .adm-usearch__sub')
          .evaluateAll((els) => els.filter((e) => e.clientWidth < 140).map((e) => e.textContent));
        // Each line has room for the order number and the start of the name
        // (a very long name may still end in "…" at 320px).
        expect(cut, `room for the order number at ${width}`).toEqual([]);
        await page.keyboard.press('Escape');
        await page.getByLabel('Search everything').fill('');
      }
      if (width === 390 || width === 1366) {
        await page.locator('.n66-tw').scrollIntoViewIfNeeded();
        await page.locator('.n66-tw').screenshot({ path: `${SHOTS}/home-tiles-${width}-${theme}.png` });
      }
    }
  }
});

/* --------------------------------------------- Parts E, F, G (no admin) */

test('Shop: no shadow at the right edge; the cart still has one when open; no "..." on cards; sold out last', async ({ page }) => {
  test.setTimeout(180_000);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/shop']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const edge = await page.evaluate(() => {
        const panel = document.querySelector('.b70-panel');
        if (!panel) return 'no panel';
        const shadow = getComputedStyle(panel).boxShadow;
        const before = getComputedStyle(panel, '::before');
        return `${shadow}|${before.opacity}`;
      });
      expect(edge, `${path} ${theme}`).toMatch(/^(none|no panel)\|?0?$/);
      await page.screenshot({ path: `${SHOTS}/shop-edge-${path === '/' ? 'home' : 'shop'}-390-${theme}.png`, clip: { x: 378, y: 0, width: 12, height: 844 } });
    }
  }
  await page.goto('/shop');
  await expect(page.locator('.product-card').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /^More options for/ })).toHaveCount(0);
  // Sold out cards come after every card that can be bought.
  const order = await page.locator('.product-card').evaluateAll((cards) =>
    cards.map((c) => (c.textContent ?? '').toLowerCase().includes('sold out') || (c.textContent ?? '').toLowerCase().includes('out of stock'))
  );
  const firstSoldOut = order.indexOf(true);
  if (firstSoldOut >= 0) expect(order.slice(firstSoldOut).every((x) => x)).toBe(true);
});

/* ---------------------------------------------- the mock-up, side by side */

test('Mock-up pictures for the side-by-side check', async ({ browser }) => {
  // A plain window: the mock-up has no viewport tag, so a phone-like
  // browser would draw it 980px wide.
  const context = await browser.newContext({ deviceScaleFactor: 2, isMobile: false });
  const page = await context.newPage();
  test.setTimeout(180_000);
  const url = pathToFileURL(resolve('design/fix-167/mock.html')).href;
  const sections: [string, number][] = [
    ['home-tiles-phone', 384],
    ['home-tiles-pc', 1720],
    ['orders-phone', 384],
    ['orders-filter-phone', 384],
    ['orders-pc', 1720],
    ['order-phone', 384],
    ['order-courier-phone', 384],
    ['order-pc', 1720],
    ['order-courier-pc', 1720],
  ];
  for (const theme of ['light', 'dark'] as const) {
    for (const [id, width] of sections) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${url}${theme === 'dark' ? '?dark' : ''}#${id}`);
      await page.waitForTimeout(100);
      await page.screenshot({ path: `${SHOTS}/mock-${id}-${theme}.png`, fullPage: true });
    }
  }
  await context.close();
});

/* ------------------------------------------------- Part G: photo tiles */

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

test('Add product: a photo tile waits, goes up under the soft cover, is done with a tick, or fails with Try again (mocked upload)', async ({ page }) => {
  test.setTimeout(180_000);
  await blockWrites(page);
  // Every upload is answered here: nothing reaches Storage. The first photo
  // is held until the test lets it go; the second fails until "Try again".
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  let failSecond = true;
  const uploads: string[] = [];
  await page.route(/\/storage\/v1\/object\/(?!public\/|sign\/|list\/|info\/)/, async (route) => {
    const method = route.request().method();
    if (method !== 'POST' && method !== 'PUT') return route.fallback();
    const url = route.request().url();
    uploads.push(url);
    const n = new Set(uploads.map((u) => u.replace(/\/card\//, '/').split('?')[0])).size;
    if (n === 1) await held;
    if (n === 2 && failSecond) return route.fulfill(json({ statusCode: '500', error: 'Internal', message: 'Sample server error' }, 500));
    return route.fulfill(json({ Key: 'product-images/test', Id: 'e2e' }));
  });
  await openAt(page, '/admin/products/new', 390, 'light');
  const input = page.getByLabel('Choose product image files');
  await expect(input).toBeAttached({ timeout: 30_000 });
  await input.setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: TINY_PNG },
    { name: 'two.png', mimeType: 'image/png', buffer: TINY_PNG },
  ]);
  // Going up: the soft cover, no line and no number; the next one waits.
  await expect(page.getByTestId('image-uploader-uploading')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId('image-uploader-waiting')).toHaveCount(1);
  await expect(page.locator('.ph-cover')).toHaveCount(2);
  const words = await page.locator('[data-testid="image-uploader-item"]').first().innerText();
  expect(words).not.toMatch(/\d+\s*%/);
  await page.screenshot({ path: `${SHOTS}/photos-going-up-390-light.png` });
  release();
  // Done: a small green tick; the second photo failed.
  await expect(page.getByTestId('image-uploader-done')).toHaveCount(1, { timeout: 60_000 });
  const failed = page.getByTestId('image-uploader-failed');
  await expect(failed).toHaveCount(1, { timeout: 60_000 });
  await expect(failed).toContainText('Upload failed');
  await expect(failed.getByTestId('image-uploader-remove-failed')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/photos-done-and-failed-390-light.png` });
  failSecond = false;
  await failed.getByTestId('image-uploader-try-again').click();
  await expect(page.getByTestId('image-uploader-done')).toHaveCount(2, { timeout: 60_000 });
  await expect(failed).toHaveCount(0);
});
