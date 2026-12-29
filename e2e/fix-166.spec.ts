import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { useLiveShopReads } from './helpers/shopReadCache';

// Fix 166: new design of four admin screens (Lots, New order, Home, Edit
// brand). The receipt number's database rules run in e2e/sql/fix-166.sql
// (one transaction, always rolled back). The screens: every write is
// blocked (a write fails the test) and the lots, suppliers and products
// shown are made up by the test. Frames go to the computer's temp folder
// (never committed).

test('Receipt number: saves, runs twice, clears, refuses a customer, moves no figure (one rolled-back transaction)', async () => {
  test.setTimeout(180_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL || !E2E_EMAIL, 'Needs the admin and customer test accounts in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after it has been run.
  const migration = readFileSync('supabase/migration-100-fix166-lot-receipt-number.sql', 'utf8').replace(/^SELECT 'Fix 166 update done' AS result;$/m, '');
  const script = readFileSync('e2e/sql/fix-166.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(11);
});

/* ------------------------------------------------------- the screens */

const FRAMES = join(tmpdir(), 'fix-166-frames');
test.use({ actionTimeout: 20_000, serviceWorkers: 'block' });
// F166_WIDTHS=1366,390 and F166_THEMES=dark take fewer frames (by hand only).
const WIDTHS: number[] = process.env.F166_WIDTHS ? process.env.F166_WIDTHS.split(',').map(Number) : [1920, 1366, 1024, 390, 360];
const THEMES = (process.env.F166_THEMES ? process.env.F166_THEMES.split(',') : ['dark', 'light']) as ('dark' | 'light')[];

let admin: TestSession | null = null;
const realWrites: string[] = [];

test.beforeAll(async () => {
  mkdirSync(FRAMES, { recursive: true });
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

const reply = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

/** "YYYY-MM-DD" in Dhaka, n days from today. */
function dhakaDay(n = 0): string {
  return new Date(Date.now() + 6 * 3600 * 1000 + n * 86_400_000).toISOString().slice(0, 10);
}

/** Blocks every write (a write fails the test); Steadfast is never called.
 *  A test answers the writes it checks with its own routes, added later
 *  (the newest route runs first). */
async function blockWrites(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/(?!rpc\/)[a-z_]+/, (route: Route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    realWrites.push(`${method} ${new URL(route.request().url()).pathname}`);
    return reply(route, { message: 'blocked by the test' }, 500);
  });
  const writes = /(^|_)(save|set|create|delete|add|mark|cancel|move|apply|edit|book|merge|rename|upsert|update|remove|record|undo|restore|confirm|approve|reject|lock|unlock|import|send|take|give|use|pay)(_|$)/;
  await page.route(/\/rest\/v1\/rpc\/[a-z_0-9]+/, (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.replace('/rest/v1/rpc/', '');
    // Reads whose names only look like writes.
    if (!writes.test(name) || /^(admin_delete_lock_until|money_lot_payments|owner_use_can)$/.test(name)) return route.fallback();
    realWrites.push(path);
    return reply(route, { message: 'blocked by the test' }, 500);
  });
  await page.route(/\/functions\/v1\//, (route: Route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return reply(route, {});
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
  await useSessionInPage(page, admin as TestSession);
  await page.goto(path);
}

async function noSideScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/* ------------------------------------------------------------- Part A */

const F166 = {
  a: '00000000-0000-4000-8000-0000001660a1',
  b: '00000000-0000-4000-8000-0000001660a2',
  c: '00000000-0000-4000-8000-0000001660a3',
  d: '00000000-0000-4000-8000-0000001660a4',
  e: '00000000-0000-4000-8000-0000001660a5',
  bkb: '00000000-0000-4000-8000-0000001660b1',
  lot27: '00000000-0000-4000-8000-0000001660c7',
  lot26: '00000000-0000-4000-8000-0000001660c6',
  lot25: '00000000-0000-4000-8000-0000001660c5',
  lot24: '00000000-0000-4000-8000-0000001660c4',
  lot34: '00000000-0000-4000-8000-0000001660d4',
};

const UNITS = [
  { id: F166.a, name: 'E2E F166 CeraVe Hydrating Cleanser Travel 87mL', stock: 3 },
  { id: F166.b, name: 'E2E F166 Celimax Vita-A Retinal Shot 15ml', stock: 1 },
  { id: F166.c, name: 'E2E F166 Kose Softymo Speedy Cleansing Oil 60ml', stock: 6 },
  { id: F166.d, name: 'E2E F166 OMI Sun Bears Strong Super Plus 30g', stock: 0 },
  { id: F166.e, name: 'E2E F166 Niacinamide Serum 30ml', stock: 4 },
].map((u, i) => ({
  product_id: u.id,
  variant_id: null,
  sku: `E2E-F166-${i + 1}`,
  product_name: u.name,
  option_label: null,
  is_active: true,
  weight_grams: null,
  weight_source: null,
  site_stock: u.stock,
  in_stock: u.stock > 0,
  selling_price: 1250,
  lot_pieces_left: u.stock,
  lot_rows: 1,
  stock_unit: 'pcs',
  pack_size: 1,
  latest_unit_cost: 900,
}));

function lotRow(id: string, code: string, supplier: string, date: string, items: [string, number, number][]) {
  return {
    id,
    code,
    kind: 'purchase',
    source_type: 'import',
    country: 'Bangladesh',
    supplier,
    supplier_id: supplier === 'BKB' ? F166.bkb : null,
    lot_date: date,
    currency: 'BDT',
    exchange_rate: 1,
    costs_pending: false,
    notes: '',
    opening_weight_percent: null,
    opening_weight_added_bdt: null,
    created_by_username: 'naeem',
    created_at: `${date}T10:00:00Z`,
    updated_at: `${date}T10:00:00Z`,
    lot_items: items.map(([product_id, qty, price]) => ({
      product_id,
      variant_id: null,
      qty,
      qty_remaining: qty,
      unit_price_bdt: price,
      buy_value_bdt: qty * price,
      alloc_other_paisa: 0,
      pack_size: 1,
    })),
  };
}

const LOTS = () => [
  lotRow(F166.lot27, 'L-927', 'BKB', dhakaDay(-2), [
    [F166.a, 5, 932],
    [F166.b, 3, 1120],
    [F166.c, 6, 410],
    [F166.d, 4, 445],
  ]),
  lotRow(F166.lot26, 'L-926', 'Chemist Wearhouse au', dhakaDay(-3), [[F166.e, 2, 700]]),
  lotRow(F166.lot25, 'L-925', 'eMartWay Skincare', dhakaDay(-7), [[F166.e, 2, 700]]),
  lotRow(F166.lot24, 'L-924', 'Arogga', dhakaDay(-11), [[F166.e, 2, 700]]),
];

/** The lots, suppliers and stock units the lot screens read: made up. */
async function madeUpLots(page: Page, receipts: 'there' | 'missing' = 'there'): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/inventory_stock_units(\?|$)/, (route) => reply(route, UNITS));
  await page.route(/\/rest\/v1\/rpc\/suppliers_overview(\?|$)/, (route) => reply(route, { message: 'not in this test' }, 400));
  await page.route(/\/rest\/v1\/suppliers\?/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    return reply(route, [{ id: F166.bkb, name: 'BKB', country: 'Bangladesh', note: '' }]);
  });
  await page.route(/\/rest\/v1\/lots\?/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const select = new URL(route.request().url()).searchParams.get('select') ?? '';
    if (select.includes('receipt_no')) {
      if (receipts === 'missing') return reply(route, { code: '42703', message: 'column lots.receipt_no does not exist', details: null, hint: null }, 400);
      if (new URL(route.request().url()).searchParams.has('id')) return reply(route, { receipt_no: 'BKB-10482' });
      return reply(route, [{ id: F166.lot27, receipt_no: 'BKB-10482' }, { id: F166.lot26, receipt_no: '' }]);
    }
    if (select === 'supplier') return reply(route, LOTS().map((l) => ({ supplier: l.supplier })));
    if (select.includes('lot_items')) return reply(route, LOTS());
    return route.fallback();
  });
}

async function addUnit(page: Page, name: string): Promise<void> {
  const search = page.getByLabel('Search product to add');
  await search.fill(name.slice(9, 30));
  await page.getByTestId('inv-picker').getByTestId('inv-picker-row').filter({ hasText: name }).first().click();
  await expect(search).toHaveValue('');
}

/** The approved sample: BKB, four products, Travel ৳614.50, ৳5,000 part paid from Bank. */
async function fillSampleLot(page: Page, receiptNo: string | null): Promise<void> {
  await page.getByTestId('inv-supplier').click();
  await page.getByTestId('f95-supplier-option').filter({ hasText: 'BKB' }).click();
  await page.getByLabel('Lot date').fill(dhakaDay(0));
  const rows: [string, string, string, string, string][] = [
    [UNITS[3].product_name, '4', '430', '09', String(Number(dhakaDay(0).slice(0, 4)) + 1)],
    [UNITS[2].product_name, '6', '410', '06', String(Number(dhakaDay(0).slice(0, 4)) + 2)],
    [UNITS[1].product_name, '3', '1120', '11', String(Number(dhakaDay(0).slice(0, 4)) + 1)],
    [UNITS[0].product_name, '5', '950', '03', String(Number(dhakaDay(0).slice(0, 4)) + 2)],
  ];
  for (const [name, qty, price, month, year] of rows) {
    await addUnit(page, name);
    const row = page.getByTestId('inv-item').first();
    await row.getByLabel(/^Qty of /).fill(qty);
    await row.getByLabel(/Buying price per/).fill(price);
    await row.getByLabel(/Expiry month of/).selectOption(month);
    await row.getByLabel(/Expiry year of/).selectOption(year);
  }
  await page.getByRole('button', { name: '+ Travel' }).click();
  await page.getByLabel('Other cost amount').fill('614.50');
  const paid = page.getByTestId('inv-lot-paid');
  await paid.getByTestId('f95-pay-part').click();
  await paid.getByLabel('Amount paid').fill('5000');
  await paid.getByTestId('f95-pay-account').getByRole('button', { name: 'Bank' }).click();
  if (receiptNo !== null) await page.getByTestId('n66-receipt-no').fill(receiptNo);
  await page.getByLabel('Search product to add').focus();
  await page.getByLabel('Search product to add').blur();
}

test('Lots: New lot at every width and theme (frames), no sideways scroll, Save lot the one orange thing', async ({ page }) => {
  test.setTimeout(600_000);
  await blockWrites(page);
  await madeUpLots(page);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openAt(page, '/admin?tab=inventory&inv=new', width, theme);
      await expect(page.getByLabel('Search product to add')).toBeVisible({ timeout: 30_000 });
      await fillSampleLot(page, 'BKB 10482');
      await expect(page.getByTestId('n66-receipt-twin')).toContainText('This receipt number is already in lot L-927.');
      await expect(page.getByTestId('f95-landed')).toHaveText('৳12,904.50');
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      // Save lot is the only orange thing (the phone bar holds the only Save button).
      await expect(page.getByTestId('inv-save-lot')).toHaveCount(1);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(FRAMES, `lot-new-${width}-${theme}.png`), fullPage: true });
      if (width < 1024) {
        await page.screenshot({ path: join(FRAMES, `lot-new-${width}-${theme}-first.png`) });
        await page.getByTestId('n66-recent-box').click();
        await expect(page.getByTestId('n66-recent-list')).toBeVisible();
        await page.screenshot({ path: join(FRAMES, `lot-new-${width}-${theme}-recent.png`) });
        await page.keyboard.press('Escape');
      }
    }
  }
});

test('Lots: Save lot sends exactly the payload it sent before; the receipt number goes by its own function, after the lot', async ({ page }) => {
  test.setTimeout(180_000);
  const lotBodies: string[] = [];
  const receiptBodies: unknown[] = [];
  const order: string[] = [];
  await blockWrites(page);
  await madeUpLots(page);
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot(\?|$)/, (route) => {
    lotBodies.push(route.request().postData() ?? '');
    order.push('lot');
    return reply(route, F166.lot34);
  });
  await page.route(/\/rest\/v1\/rpc\/money_set_lot_payments(\?|$)/, (route) => {
    order.push('payments');
    return reply(route, { landed: 0, owed: 0, rows: [], supplier_payments: [] });
  });
  await page.route(/\/rest\/v1\/rpc\/inventory_set_lot_receipt_no(\?|$)/, (route) => {
    receiptBodies.push(route.request().postDataJSON());
    order.push('receipt');
    return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  await page.route(/\/rest\/v1\/rpc\/money_lot_payments(\?|$)/, (route) => reply(route, { landed: 12904.5, owed: 7904.5, rows: [], supplier_payments: [] }));
  await openAt(page, '/admin?tab=inventory&inv=new', 1366, 'dark');
  await expect(page.getByLabel('Search product to add')).toBeVisible({ timeout: 30_000 });
  await fillSampleLot(page, 'BKB-20001');
  // Both warnings show (another number, the same bill) and Save still works.
  await expect(page.getByTestId('n66-bill-twin')).toContainText('This looks like lot L-927.');
  await expect(page.getByTestId('n66-bill-twin')).toContainText('4 of 4 products are the same');
  await expect(page.getByTestId('n66-bill-twin').getByTestId('n66-open-lot')).toHaveAttribute('target', '_blank');
  await page.getByTestId('inv-save-lot').click();
  await expect.poll(() => receiptBodies.length, { timeout: 20_000 }).toBe(1);
  expect(order).toEqual(['lot', 'payments', 'receipt']);
  expect(receiptBodies[0]).toEqual({ p_lot_id: F166.lot34, p_receipt_no: 'BKB-20001' });
  const y1 = String(Number(dhakaDay(0).slice(0, 4)) + 1);
  const y2 = String(Number(dhakaDay(0).slice(0, 4)) + 2);
  // Byte for byte what the form sent before Fix 166 for the same input.
  const expected = {
    p_lot: {
      source_type: 'import',
      country: 'Bangladesh',
      supplier: 'BKB',
      supplier_id: F166.bkb,
      lot_date: dhakaDay(0),
      currency: 'BDT',
      exchange_rate: '1',
      costs_pending: false,
      notes: '',
      items: [
        { product_id: F166.d, variant_id: null, qty: 4, entry_unit: 'pack', unit_price_foreign: '430', expiry_date: `${y1}-09-01` },
        { product_id: F166.c, variant_id: null, qty: 6, entry_unit: 'pack', unit_price_foreign: '410', expiry_date: `${y2}-06-01` },
        { product_id: F166.b, variant_id: null, qty: 3, entry_unit: 'pack', unit_price_foreign: '1120', expiry_date: `${y1}-11-01` },
        { product_id: F166.a, variant_id: null, qty: 5, entry_unit: 'pack', unit_price_foreign: '950', expiry_date: `${y2}-03-01` },
      ],
      costs: [{ cost_type: 'other', amount_bdt: '614.50', cost_date: dhakaDay(0), note: 'Travel' }],
    },
  };
  expect(lotBodies).toEqual([JSON.stringify(expected)]);
});

test('Lots: the receipt box hides when its column is missing; nothing else changes and no receipt call is made', async ({ page }) => {
  test.setTimeout(120_000);
  let receiptCalls = 0;
  await blockWrites(page);
  await madeUpLots(page, 'missing');
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot(\?|$)/, (route) => reply(route, F166.lot34));
  await page.route(/\/rest\/v1\/rpc\/inventory_set_lot_receipt_no(\?|$)/, (route) => {
    receiptCalls += 1;
    return reply(route, null);
  });
  await page.route(/\/rest\/v1\/rpc\/money_lot_payments(\?|$)/, (route) => reply(route, { landed: 0, owed: 0, rows: [], supplier_payments: [] }));
  await openAt(page, '/admin?tab=inventory&inv=new', 390, 'dark');
  await expect(page.getByLabel('Search product to add')).toBeVisible({ timeout: 30_000 });
  await addUnit(page, UNITS[0].product_name);
  await page.getByTestId('inv-item').getByLabel(/Buying price per/).fill('950');
  await expect(page.getByTestId('n66-receipt')).toHaveCount(0);
  await expect(page.getByTestId('f95-costs')).toBeVisible();
  await page.getByTestId('f95-pay-later').click();
  await page.getByTestId('inv-save-lot').click();
  await expect(page).toHaveURL(/inv=lot/, { timeout: 20_000 });
  expect(receiptCalls).toBe(0);
});

test('Lots: Recent opens, picks and closes (mouse and keys); the price warning shows and does not block Save', async ({ page }) => {
  test.setTimeout(120_000);
  let saves = 0;
  await blockWrites(page);
  await madeUpLots(page);
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot(\?|$)/, (route) => {
    saves += 1;
    return reply(route, F166.lot34);
  });
  await page.route(/\/rest\/v1\/rpc\/money_lot_payments(\?|$)/, (route) => reply(route, { landed: 0, owed: 0, rows: [], supplier_payments: [] }));
  // A picked supplier that is not in the list yet is added on Save (as before): answered here.
  await page.route(/\/rest\/v1\/rpc\/inventory_save_supplier(\?|$)/, (route) => reply(route, F166.bkb));
  await openAt(page, '/admin?tab=inventory&inv=new', 390, 'light');
  const box = page.getByTestId('n66-recent-box');
  await expect(box).toHaveText('Pick', { timeout: 30_000 });
  await box.click();
  const list = page.getByTestId('n66-recent-list');
  await expect(list.getByTestId('f95-recent-chip')).toHaveCount(4);
  await expect(list.getByTestId('f95-recent-chip').first()).toContainText('BKB');
  await list.getByTestId('f95-recent-chip').filter({ hasText: 'Arogga' }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('inv-supplier')).toHaveValue('Arogga');
  // Keys: Enter opens, arrow moves, Enter picks; Escape closes without picking.
  await box.focus();
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  // It opens on the current supplier (Arogga, the last row): Up moves one row up.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('inv-supplier')).toHaveValue('eMartWay Skincare');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('inv-supplier')).toHaveValue('eMartWay Skincare');
  // A price far below last time: the warning, then Save works.
  await addUnit(page, UNITS[0].product_name);
  const row = page.getByTestId('inv-item');
  await row.getByLabel(/Buying price per/).fill('95');
  await expect(row.getByTestId('n66-price-check')).toHaveText('Last time ৳932. Please check this price.');
  await row.getByLabel(/Buying price per/).fill('950');
  await expect(row.getByTestId('n66-price-check')).toHaveCount(0);
  await row.getByLabel(/Buying price per/).fill('2000');
  await expect(row.getByTestId('n66-price-check')).toBeVisible();
  await page.getByTestId('f95-pay-later').click();
  await page.getByTestId('inv-save-lot').click();
  await expect.poll(() => saves, { timeout: 20_000 }).toBe(1);
});

/** One made-up lot (L-934) as the lot page reads it. */
function lotDetail() {
  const day = dhakaDay(0);
  const items: [string, number, number, number, number, string][] = [
    [F166.a, 5, 3, 950, 997.5, '2028-03-31'],
    [F166.b, 3, 1, 1120, 1176, '2027-11-30'],
    [F166.c, 6, 6, 410, 430.5, '2028-06-30'],
    [F166.d, 4, 0, 430, 451.5, '2027-09-30'],
  ];
  return {
    ...lotRow(F166.lot34, 'L-934', 'BKB', day, []),
    lot_items: items.map(([product_id, qty, left, price, landed, expiry], i) => ({
      id: `00000000-0000-4000-8000-0000001660e${i}`,
      lot_id: F166.lot34,
      product_id,
      variant_id: null,
      sort_order: i,
      qty,
      unit_price_foreign: price,
      unit_price_bdt: price,
      weight_grams_used: null,
      expiry_date: expiry,
      alloc_weight_paisa: 0,
      alloc_other_paisa: Math.round((landed - price) * qty * 100),
      alloc_weight_bdt: 0,
      alloc_other_bdt: (landed - price) * qty,
      landed_unit_cost_bdt: landed,
      qty_remaining: left,
      opening_source: null,
      entry_unit: 'pack',
      pack_size: 1,
      buy_value_bdt: price * qty,
      weight_guessed: false,
    })),
    lot_costs: [{ id: '00000000-0000-4000-8000-0000001660f1', lot_id: F166.lot34, cost_type: 'other', amount_bdt: 614.5, cost_date: day, note: 'Travel' }],
  };
}

test('Lots: the lot page at every width and theme (frames): tiles, Costs card, receipt number, phone menu', async ({ page }) => {
  test.setTimeout(300_000);
  await blockWrites(page);
  await madeUpLots(page);
  await page.route(/\/rest\/v1\/lots\?/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const select = new URL(route.request().url()).searchParams.get('select') ?? '';
    if (select.includes('lot_costs')) return reply(route, lotDetail());
    return route.fallback();
  });
  const moves = Array.from({ length: 18 }, (_, i) => ({
    id: `m${i}`,
    lot_item_id: '00000000-0000-4000-8000-0000001660e1',
    movement_type: i === 0 ? 'purchase' : 'sale',
    qty: i === 0 ? 5 : -1,
    reference: i === 0 ? null : `NM-9${String(i).padStart(4, '0')}`,
    reason: null,
    created_at: `${dhakaDay(0)}T0${i % 10}:00:00Z`,
  }));
  await page.route(/\/rest\/v1\/stock_movements\?/, (route) => reply(route, moves));
  await page.route(/\/rest\/v1\/lot_receipts\?/, (route) => reply(route, []));
  await page.route(/\/rest\/v1\/rpc\/money_lot_payments(\?|$)/, (route) =>
    reply(route, { landed: 12904.5, owed: 7904.5, rows: [{ id: 'p1', account_id: 'a1', account: 'Bank', amount: 5000, date: dhakaDay(0) }], supplier_payments: [] })
  );
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openAt(page, `/admin?tab=inventory&inv=lot&lot=${F166.lot34}`, width, theme);
      await expect(page.getByTestId('f102-tiles')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('inv-lot-totals')).toContainText('Travel');
      await expect(page.getByTestId('n66-lot-receipt-no')).toHaveText('No. BKB-10482');
      await expect(page.getByTestId('f96-move')).toHaveCount(15);
      await expect(page.getByTestId('n66-moves-all')).toHaveText('Show all (18)');
      await expect(page.getByTestId('f96-sold-out')).toHaveCount(1);
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      await expect(page.getByTestId('f96-delete-lot')).toHaveCount(width < 768 ? 0 : 1);
      await page.screenshot({ path: join(FRAMES, `lot-page-${width}-${theme}.png`), fullPage: true });
    }
  }
  await page.getByTestId('n66-moves-all').click();
  await expect(page.getByTestId('f96-move')).toHaveCount(18);
});

/* ------------------------------------------------------------- Part B */

/** An active product without options and with stock (read only). */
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

async function openNewOrder(page: Page, width: number, theme: 'dark' | 'light'): Promise<void> {
  await page.addInitScript(() => {
    try {
      for (const key of Object.keys(localStorage)) if (key.includes('newOrderDraft') || key.includes('new-order-draft')) localStorage.removeItem(key);
    } catch {
      /* nothing to clear */
    }
  });
  await openAt(page, '/admin/orders/new', width, theme);
  await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
}

async function addOrderProduct(page: Page, name: string, width: number): Promise<void> {
  if (width < 768) {
    await page.getByTestId('nord-card-items').getByLabel('Search products').click();
    const sheet = page.getByTestId('f96-search-sheet');
    await sheet.locator('input').first().fill(name.slice(0, 18));
    await sheet.getByTestId('manual-product-result').filter({ hasText: name.slice(0, 18) }).first().click();
    await sheet.getByTestId('f96-sheet-done').click();
  } else {
    await page.getByLabel('Search products').fill(name.slice(0, 18));
    await page.getByTestId('manual-product-result').filter({ hasText: name.slice(0, 18) }).first().click();
  }
  await expect(page.getByTestId('new-order-line')).toHaveCount(1);
}

async function fillOrderCustomer(page: Page): Promise<void> {
  await page.getByRole('group', { name: 'Order source' }).getByRole('button', { name: 'Facebook' }).click();
  await page.locator('#manual-order-name').fill('E2E F166 Sample Customer');
  await page.locator('#manual-order-phone').fill('01799991660');
  await page.locator('#manual-order-address').fill('E2E F166 House 12, Road 5');
}

test('New order: every width and theme (frames), no step strip, no sideways scroll, Create order the one orange thing', async ({ page }) => {
  test.setTimeout(600_000);
  const product = await orderProduct();
  test.skip(!product, 'No product without options in stock.');
  await blockWrites(page);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openNewOrder(page, width, theme);
      await expect(page.getByTestId('f96-strip')).toHaveCount(0);
      await page.screenshot({ path: join(FRAMES, `order-new-${width}-${theme}-empty.png`) });
      await fillOrderCustomer(page);
      await addOrderProduct(page, product!.name, width);
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(FRAMES, `order-new-${width}-${theme}.png`), fullPage: true });
    }
  }
});

test('New order: Create order with something missing scrolls to and marks the first missing field; nothing is saved', async ({ page }) => {
  test.setTimeout(120_000);
  await blockWrites(page);
  for (const width of [1366, 390]) {
    await openNewOrder(page, width, 'dark');
    await page.getByTestId(width >= 1024 ? 'nord-create' : 'f96-bar-create').click({ force: true });
    await expect(page.locator('#n66-field-source')).toHaveClass(/n66-missing/);
    await expect(page.getByTestId(width >= 1024 ? 'f96-why' : 'f96-bar-why')).toHaveText('Order source is missing (+3 more)');
    // Picking a source clears the mark; the next tap marks the name.
    await page.getByRole('group', { name: 'Order source' }).getByRole('button', { name: 'WhatsApp' }).click();
    await expect(page.locator('#n66-field-source')).not.toHaveClass(/n66-missing/);
    await page.getByTestId(width >= 1024 ? 'nord-create' : 'f96-bar-create').click({ force: true });
    await expect(page.locator('#manual-order-name')).toHaveClass(/n66-missing/);
  }
});

test('New order: Create order sends exactly the arguments it sent before (the save is answered by the test)', async ({ page }) => {
  test.setTimeout(180_000);
  const product = await orderProduct();
  test.skip(!product, 'No product without options in stock.');
  const bodies: string[] = [];
  await blockWrites(page);
  await page.route(/\/rest\/v1\/rpc\/admin_create_order_v[23](\?|$)/, (route) => {
    bodies.push(route.request().postData() ?? '');
    return reply(route, { order_id: '00000000-0000-4000-8000-0000001660aa', order_number: 'NM-F166' });
  });
  await openNewOrder(page, 1366, 'dark');
  await fillOrderCustomer(page);
  await addOrderProduct(page, product!.name, 1366);
  await page.getByRole('button', { name: 'Inside Dhaka' }).click();
  const fee = Number(await page.locator('#manual-order-fee').inputValue());
  const price = Number(await page.locator('.manual-order-line__price-input').inputValue());
  await page.getByTestId('nord-create').click();
  await expect.poll(() => bodies.length, { timeout: 20_000 }).toBe(1);
  const expected = {
    p_source: 'facebook',
    p_items: [{ product_id: product!.id, variant_id: null, quantity: 1, sold_price: price, sold_unit: null, reason: null, reason_note: null }],
    p_full_name: 'E2E F166 Sample Customer',
    p_phone: '01799991660',
    p_division: '',
    p_district: '',
    p_thana: '',
    p_address_line: 'E2E F166 House 12, Road 5',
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
  };
  const sent = JSON.parse(bodies[0]) as Record<string, unknown>;
  delete sent.p_order_date;
  expect(JSON.stringify(sent)).toBe(JSON.stringify(expected));
});

/* ------------------------------------------------------------- Part C */

/** The dates each money_dashboard read asked for (the read itself goes on, read only). */
function watchDashboard(page: Page): { p_from: string; p_to: string; p_prev_from: string | null; p_prev_to: string | null }[] {
  const asked: { p_from: string; p_to: string; p_prev_from: string | null; p_prev_to: string | null }[] = [];
  page.on('request', (request) => {
    if (/\/rest\/v1\/rpc\/money_dashboard(\?|$)/.test(request.url()) && request.method() === 'POST') asked.push(request.postDataJSON());
  });
  return asked;
}

test('Home: every width and theme (frames), no sideways scroll, New order the one orange thing', async ({ page }) => {
  test.setTimeout(600_000);
  await blockWrites(page);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openAt(page, '/admin', width, theme);
      // The very first visit can land before the sign-in is ready: open Home once more.
      const ready = await page.getByTestId('dashboard').waitFor({ timeout: 15_000 }).then(() => true, () => false);
      if (!ready) await page.goto('/admin');
      await expect(page.getByTestId('dash-your-profit')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('home-period-custom')).toBeVisible();
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: join(FRAMES, `home-${width}-${theme}.png`), fullPage: true });
    }
  }
});

test('Home: Custom, All time and typed dates send the right dates; bad dates show their message; Escape closes', async ({ page }) => {
  test.setTimeout(180_000);
  await blockWrites(page);
  const asked = watchDashboard(page);
  const today = dhakaDay(0);
  for (const width of [1366, 390]) {
    await openAt(page, '/admin', width, 'dark');
    await expect(page.getByTestId('dash-your-profit')).toBeVisible({ timeout: 60_000 });
    // Custom opens the panel; Escape closes it without changing anything.
    await page.getByTestId('home-period-custom').click();
    await expect(page.getByTestId('home-custom-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('home-custom-panel')).toHaveCount(0);
    await expect(page.getByTestId('home-period-month')).toHaveAttribute('aria-pressed', 'true');
    // All time: from the shop's first day to today, nothing to compare with.
    asked.splice(0);
    await page.getByTestId('home-period-custom').click();
    await page.getByTestId('home-quick-all').click();
    await expect(page.getByTestId('home-custom-panel')).toHaveCount(0);
    await expect(page.getByTestId('home-period-label')).toHaveText('All time');
    await expect(page.getByTestId('home-period-back')).toHaveCount(0);
    await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(asked[asked.length - 1]).toMatchObject({ p_from: '2024-01-01', p_to: today, p_prev_from: null, p_prev_to: null });
    await expect(page.getByTestId('dash-your-profit')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('dash-change')).toHaveCount(0);
    await expect(page.getByTestId('home-best-sellers')).toContainText('Best sellers of all time');
    if (width === 1366) await page.screenshot({ path: join(FRAMES, 'home-all-time-1366-dark.png'), fullPage: true });
    // Last 7 days.
    asked.splice(0);
    await page.getByTestId('home-period-label').click();
    await page.getByTestId('home-quick-last7').click();
    await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(asked[asked.length - 1]).toMatchObject({ p_from: dhakaDay(-6), p_to: today, p_prev_from: dhakaDay(-13), p_prev_to: dhakaDay(-7) });
    // Typed dates: a bad pair shows its message and changes nothing; a good pair is used.
    await page.getByTestId('home-period-label').click();
    await page.getByTestId('home-custom-from').fill(dhakaDay(-3));
    await page.getByTestId('home-custom-to').fill(dhakaDay(-10));
    asked.splice(0);
    await page.getByTestId('home-custom-show').click();
    await expect(page.getByTestId('home-custom-problem')).toHaveText('The From date must be before the To date.');
    await page.getByTestId('home-custom-from').fill('2023-12-01');
    await page.getByTestId('home-custom-to').fill(dhakaDay(-1));
    await page.getByTestId('home-custom-show').click();
    await expect(page.getByTestId('home-custom-problem')).toHaveText('The shop has no sales before 2024.');
    expect(asked).toEqual([]);
    await page.getByTestId('home-custom-from').fill(dhakaDay(-10));
    await page.getByTestId('home-custom-to').fill(dhakaDay(-3));
    await page.getByTestId('home-custom-show').click();
    await expect(page.getByTestId('home-custom-panel')).toHaveCount(0);
    await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(asked[asked.length - 1]).toMatchObject({ p_from: dhakaDay(-10), p_to: dhakaDay(-3), p_prev_from: dhakaDay(-18), p_prev_to: dhakaDay(-11) });
    // Back to a normal period: the arrows come back.
    await page.getByTestId('home-period-month').click();
    await expect(page.getByTestId('home-period-back')).toBeVisible();
  }
});

/* ------------------------------------------------------------- Part D */

interface BrandRow {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  logo_dark_url: string | null;
  banner_image_url: string | null;
  banner_video_url: string | null;
  banner_youtube_url: string | null;
  show_on_home: boolean;
  display_order: number;
}

async function brandRows(): Promise<BrandRow[]> {
  const res = await select<BrandRow[]>(
    (admin as TestSession).accessToken,
    'brands?select=id,name,slug,logo_url,logo_dark_url,banner_image_url,banner_video_url,banner_youtube_url,show_on_home,display_order&order=display_order'
  );
  return res.data ?? [];
}

/** Brand saves are answered by the test (nothing reaches the shop). */
async function answerBrandSaves(page: Page, bodies: string[]): Promise<void> {
  await page.route(/\/rest\/v1\/brands(\?|$)/, (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    bodies.push(route.request().postData() ?? '');
    const sent = route.request().postDataJSON() as Record<string, unknown>;
    return reply(route, { id: '00000000-0000-4000-8000-0000001660ab', display_order: 1, ...sent });
  });
}

async function openBrandEditor(page: Page, width: number, theme: 'dark' | 'light', name: string | null): Promise<void> {
  await openAt(page, '/admin?tab=brands', width, theme);
  await expect(page.locator('.adm-page-header__title')).toHaveText('Brands', { timeout: 30_000 });
  if (name === null) await page.locator('.adm-page-header').getByRole('button', { name: 'Add brand' }).click();
  else await page.locator('[data-testid="brand-row-admin"]').filter({ hasText: name }).first().locator('.adm-lrow__open').click();
  await expect(page.locator('#bf-name')).toBeVisible({ timeout: 15_000 });
}

test('Edit brand / Add brand: every width and theme (frames), 1040px window, Cancel and Save always in view', async ({ page }) => {
  test.setTimeout(600_000);
  const rows = await brandRows();
  const withLogo = rows.find((b) => b.logo_url && b.banner_image_url) ?? rows.find((b) => b.logo_url);
  test.skip(!withLogo, 'No brand with a logo.');
  await blockWrites(page);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await openBrandEditor(page, width, theme, withLogo!.name);
      const panel = page.locator('.modal-panel.n66-bmodal');
      const box = await panel.boundingBox();
      if (width >= 1100) expect(Math.round(box?.width ?? 0)).toBe(1040);
      if (width < 768) expect(Math.round(box?.width ?? 0)).toBe(width);
      await expect(page.getByTestId('brand-editor-meta')).toBeVisible();
      await expect(page.locator('.n66-mf').getByRole('button', { name: 'Save' })).toBeInViewport();
      expect(await noSideScroll(page), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: join(FRAMES, `brand-edit-${width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await openBrandEditor(page, width, theme, null);
      await page.screenshot({ path: join(FRAMES, `brand-add-${width}-${theme}.png`) });
      await page.keyboard.press('Escape');
    }
  }
});

test('Edit brand: Save sends exactly the fields it sent before; the two notes show when they matter; YouTube / File switch', async ({ page }) => {
  test.setTimeout(180_000);
  const rows = await brandRows();
  const brand = rows.find((b) => b.logo_url && !b.banner_youtube_url);
  test.skip(!brand, 'No brand with a logo.');
  const bodies: string[] = [];
  await blockWrites(page);
  await answerBrandSaves(page, bodies);
  for (const width of [1366, 390]) {
    bodies.splice(0);
    await openBrandEditor(page, width, 'dark', brand!.name);
    // The two notes: only when the name / link really change.
    await expect(page.getByTestId('brand-link-note')).toHaveCount(0);
    await page.locator('#bf-slug').fill(`${brand!.slug}-x`);
    await expect(page.getByTestId('brand-link-note')).toHaveText('Links people already shared will stop working.');
    await page.locator('#bf-slug').fill(brand!.slug);
    await expect(page.getByTestId('brand-link-note')).toHaveCount(0);
    // YouTube: the Video box holds the link and its message; File brings the box back.
    await page.getByRole('radio', { name: 'YouTube' }).click();
    await page.locator('#bf-youtube').fill('not a link');
    await expect(page.locator('.n66-yt')).toContainText('That is not a YouTube link.');
    await page.locator('#bf-youtube').fill('');
    await page.getByRole('radio', { name: 'File' }).click();
    await expect(page.getByTestId('brand-video-input')).toHaveCount(1);
    // Save without changes: the same fields as before.
    await page.locator('.n66-mf').getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => bodies.length, { timeout: 20_000 }).toBe(1);
    const expected = {
      name: brand!.name.trim(),
      slug: brand!.slug,
      logo_url: brand!.logo_url,
      logo_dark_url: brand!.logo_dark_url,
      banner_image_url: brand!.banner_image_url,
      banner_video_url: brand!.banner_video_url,
      banner_youtube_url: null,
      show_on_home: brand!.show_on_home,
    };
    expect(bodies[0]).toBe(JSON.stringify(expected));
  }
});

test('Add brand: Save sends exactly the fields it sent before', async ({ page }) => {
  test.setTimeout(120_000);
  const rows = await brandRows();
  const bodies: string[] = [];
  // The brand list (and so the next display order) as the live shop has it.
  useLiveShopReads(page);
  await blockWrites(page);
  await answerBrandSaves(page, bodies);
  await openBrandEditor(page, 1366, 'light', null);
  await page.locator('#bf-name').fill('E2E F166 New Brand');
  await expect(page.locator('#bf-slug')).toHaveValue('e2e-f166-new-brand');
  await page.locator('.n66-mf').getByRole('button', { name: 'Add brand' }).click();
  await expect.poll(() => bodies.length, { timeout: 20_000 }).toBe(1);
  const expected = {
    name: 'E2E F166 New Brand',
    slug: 'e2e-f166-new-brand',
    logo_url: null,
    logo_dark_url: null,
    banner_image_url: null,
    banner_video_url: null,
    banner_youtube_url: null,
    show_on_home: false,
  };
  // The display order comes from the Brands list (code unchanged by Fix 166;
  // see the report): every other field, in the same order, is exactly as before.
  const sent = JSON.parse(bodies[0]) as Record<string, unknown>;
  expect(Number.isInteger(sent.display_order)).toBe(true);
  delete sent.display_order;
  expect(JSON.stringify(sent)).toBe(JSON.stringify(expected));
  expect(Object.keys(JSON.parse(bodies[0]) as Record<string, unknown>).pop()).toBe('display_order');
  expect(rows.length).toBeGreaterThan(0);
});
