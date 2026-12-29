import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, rpc, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 95: the Inventory page and New lot / Edit lot redesign, the supplier
// dropdown and Rename supplier.
//
// The live shop is never changed:
//   - Rename supplier's database rules run in e2e/sql/fix-95.sql (made-up
//     suppliers, one transaction that is always rolled back);
//   - the screens use made-up suppliers answered in the test browser, and
//     every Save is answered in the browser too (no lot, payment or
//     supplier is written). Storage pictures are placeholders (./fixtures).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-95-screens';
const FAKE_LOT = '00000000-0000-4000-8000-000000000f95';
const SYDNEY = { id: '00000000-0000-4000-8000-0000000f9501', name: 'E2E F95 Sydney', country: 'Australia', note: '' };
const SEOUL = { id: '00000000-0000-4000-8000-0000000f9502', name: 'E2E F95 Seoul', country: 'Korea', note: '' };

interface Unit {
  product_id: string;
  variant_id: string | null;
  sku: string;
  product_name: string;
  option_label: string | null;
  is_active: boolean;
  pack_size: number;
}

let admin: TestSession;
let units: Unit[] = [];

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  const res = await rpc<Unit[]>(admin.accessToken, 'inventory_stock_units');
  units = (res.data ?? []).filter((u) => u.is_active && u.option_label === null && Number(u.pack_size) === 1);
});

async function json(route: Route, body: unknown, status = 200): Promise<void> {
  await route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
}

/** The two made-up suppliers instead of the real list (and what is owed to them). */
const SUPPLIERS_READ = /\/rest\/v1\/suppliers\?select=id/;
const SUPPLIERS_OVERVIEW = /\/rest\/v1\/rpc\/suppliers_overview(\?|$)/;

async function madeUpSuppliers(page: Page): Promise<void> {
  await page.route(SUPPLIERS_READ, (route) => json(route, [SEOUL, SYDNEY]));
  await page.route(SUPPLIERS_OVERVIEW, (route) =>
    json(route, {
      suppliers: [
        { ...SYDNEY, phone: null, opening: 0, lots: [{ id: 'x1', code: 'L-1', lot_date: '2026-12-01', due: 5000, landed: 5000 }], payments: [] },
        { ...SEOUL, phone: null, opening: 0, lots: [], payments: [] },
      ],
      unlinked: { owed: 0, lots: 0 },
    })
  );
}

async function openNewLot(page: Page, width: number, theme: 'dark' | 'light' = 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: width > 900 ? 1000 : 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=inventory&inv=new');
  await expect(page.getByLabel('Search product to add')).toBeVisible({ timeout: 30_000 });
}

async function addBySearch(page: Page, unit: Unit): Promise<void> {
  const search = page.getByLabel('Search product to add');
  await search.fill(unit.product_name.slice(0, 24));
  await page.getByTestId('inv-picker').getByTestId('inv-picker-row').filter({ hasText: unit.product_name }).first().click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
}

/** Elements painted in the brand orange (either shade) inside the screen. */
async function orangeCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);
    const targets = ['#ff7a45', getComputedStyle(document.documentElement).getPropertyValue('--adm-or').trim() || '#f2592a'].map((c) => {
      probe.style.color = c;
      return getComputedStyle(probe).color;
    });
    probe.remove();
    return [...document.querySelectorAll('section.inv *')].filter((el) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (targets.includes(s.backgroundColor) || targets.includes(s.color));
    }).length;
  });
}

/* ------------------------------------------------- the database rules */

test('database: Rename supplier refuses a name another supplier has, renames the lots, Super Admin only (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const migration = readFileSync('supabase/migration-088-fix95-supplier-rename.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
    .replace(/^SELECT 'Fix 95.*$/m, '');
  const script = readFileSync('e2e/sql/fix-95.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL).replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(7);
});

/* ------------------------------------------------- Where it came from */

test('Supplier dropdown lists every supplier (with what is owed), filters as you type, and picking one fills its country', async ({ page }) => {
  test.setTimeout(120_000);
  await madeUpSuppliers(page);
  await openNewLot(page, 1440);
  const field = page.getByTestId('inv-supplier');
  await field.click();
  const list = page.getByTestId('f95-supplier-list');
  await expect(list).toBeVisible();
  await expect(list.getByTestId('f95-supplier-option').filter({ hasText: SYDNEY.name })).toContainText('you owe ৳5,000');
  await expect(list.getByTestId('f95-supplier-option').filter({ hasText: SEOUL.name })).toContainText('Paid');
  // Typing filters; arrow keys + Enter pick.
  await field.fill('E2E F95 S');
  await expect(list.getByTestId('f95-supplier-option')).toHaveCount(2);
  await field.fill('E2E F95 Se');
  await expect(list.getByTestId('f95-supplier-option')).toHaveCount(1);
  await expect(list.getByTestId('f95-supplier-add')).toBeVisible();
  await field.press('Enter');
  await expect(field).toHaveValue(SEOUL.name);
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId('inv-country')).toContainText('South Korea');
  // Clicking works too.
  await field.click();
  await page.getByTestId('f95-supplier-option').filter({ hasText: SYDNEY.name }).click();
  await expect(field).toHaveValue(SYDNEY.name);
  await expect(page.getByTestId('inv-country')).toContainText('Australia');
  // A new name offers "+ Add new supplier".
  await field.fill('E2E F95 Brand new');
  await expect(page.getByTestId('f95-supplier-add')).toContainText('+ Add new supplier “E2E F95 Brand new”');
});

test('Rename supplier: a name another supplier already has is refused, in the page (no browser prompt)', async ({ page }) => {
  test.setTimeout(120_000);
  await madeUpSuppliers(page);
  const calls: unknown[] = [];
  await page.route(/\/rest\/v1\/rpc\/supplier_rename(\?|$)/, (route) => {
    calls.push(route.request().postDataJSON());
    return json(route, { code: 'P0001', message: 'A supplier with this name already exists', details: null, hint: null }, 400);
  });
  const browserDialogs: string[] = [];
  page.on('dialog', (d) => {
    browserDialogs.push(d.message());
    void d.dismiss();
  });
  await openNewLot(page, 1440);
  await page.getByTestId('inv-supplier').click();
  await page.getByTestId('f95-supplier-option').filter({ hasText: SYDNEY.name }).click();
  await page.getByTestId('inv-supplier-rename').click();
  const dialog = page.getByTestId('f95-rename-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('New supplier name').fill(SEOUL.name);
  await dialog.getByTestId('f95-rename-save').click();
  await expect(dialog.getByTestId('f95-rename-error')).toHaveText('A supplier with this name already exists');
  expect(calls).toEqual([{ p_id: SYDNEY.id, p_name: SEOUL.name }]);
  expect(browserDialogs).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/rename-refused-1440.png` });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('inv-supplier')).toHaveValue(SYDNEY.name);
});

/* ------------------------------------------------------------ Products */

test('Product search: each result shows a photo (or letters), a new product goes to the top, every product added now marked NEW', async ({ page }) => {
  test.setTimeout(120_000);
  const withThumb = await select<{ id: string; name: string; image_urls_thumb: string[] | null }[]>(
    admin.accessToken,
    'products?select=id,name,image_urls_thumb&is_active=eq.true&image_urls_thumb=not.is.null&limit=200'
  );
  const photo = (withThumb.data ?? []).find((p) => (p.image_urls_thumb ?? []).some((u) => /\/(thumb|card)\//.test(u)) && units.some((u) => u.product_id === p.id));
  test.skip(!photo, 'No product with a small photo.');
  const first = units.find((u) => u.product_id === photo!.id)!;
  const second = units.find((u) => u.product_id !== first.product_id && !u.product_name.includes(first.product_name.slice(0, 10)))!;
  await openNewLot(page, 1440);
  await page.getByLabel('Search product to add').fill(first.product_name.slice(0, 24));
  const rows = page.getByTestId('inv-picker').getByTestId('inv-picker-row');
  await expect(rows.first()).toBeVisible();
  const count = await rows.count();
  for (let i = 0; i < count; i += 1) await expect(rows.nth(i).getByTestId('f95-thumb')).toHaveCount(1);
  await expect(rows.filter({ hasText: first.product_name }).first().locator('img.f95-thumb')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/search-results-1440.png` });
  await rows.filter({ hasText: first.product_name }).first().click();
  await addBySearch(page, second);
  const items = page.getByTestId('inv-item');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText(second.product_name);
  // Fix 102: every product added in this visit shows NEW; only the newest is data-new.
  await expect(items.nth(0).locator('.f102-new')).toHaveText('NEW');
  await expect(items.nth(0)).toHaveAttribute('data-new', 'true');
  await expect(items.nth(1)).toContainText(first.product_name);
  await expect(items.nth(1).locator('.f102-new')).toHaveText('NEW');
  await expect(items.nth(1)).not.toHaveAttribute('data-new', 'true');
  // Empty buying price: soft red, and the summary counts it.
  await expect(page.getByTestId('f95-missing-price')).toHaveText('2 products have no buying price');
  await items.nth(0).getByLabel(/Buying price per/).fill('520');
  await expect(page.getByTestId('f95-missing-price')).toHaveText('1 product has no buying price');
});

test('Expiry month + year save exactly what MM/YYYY saved; Part paid saves the same "Paid for this lot" row (Save answered in the browser)', async ({ page }) => {
  test.setTimeout(120_000);
  const lotBodies: { p_lot: { items: { expiry_date: string | null; qty: number; unit_price_foreign: string }[]; supplier: string } }[] = [];
  const payBodies: { p_lot_id: string; p_rows: { account_id: string; amount: number; date: string }[] }[] = [];
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot(\?|$)/, (route) => {
    lotBodies.push(route.request().postDataJSON());
    return json(route, FAKE_LOT);
  });
  await page.route(/\/rest\/v1\/rpc\/money_set_lot_payments(\?|$)/, (route) => {
    payBodies.push(route.request().postDataJSON());
    return json(route, { landed: 0, owed: 0, rows: [], supplier_payments: [] });
  });
  await page.route(/\/rest\/v1\/rpc\/inventory_save_supplier(\?|$)/, () => {
    throw new Error('No supplier may be saved by this test');
  });
  await openNewLot(page, 390);
  await addBySearch(page, units[0]);
  const row = page.getByTestId('inv-item');
  await row.getByLabel(/One more/).click();
  await expect(row.getByLabel(/^Qty of /)).toHaveValue('2');
  await row.getByLabel(/Buying price per/).fill('1250.50');
  await row.getByLabel(/Expiry month of/).selectOption('03');
  await row.getByLabel(/Expiry year of/).selectOption('2027');
  await expect(page.getByTestId('inv-lot-total')).toContainText('৳2,501');
  await expect(row.getByTestId('inv-item-calc')).toContainText('৳1,250.50');
  // Fix 166 at phone width: name and cost per pc on top, then Qty | Buying price | Expiry on one line.
  const tops = await row.locator(':scope > div').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  // :scope > div = name, qty, price, expiry, cost (row total is hidden on a phone)
  expect(Math.abs(tops[1] - tops[2])).toBeLessThan(12);
  expect(Math.abs(tops[2] - tops[3])).toBeLessThan(12);
  expect(tops[1]).toBeGreaterThan(tops[0] + 20);
  expect(tops[4]).toBeLessThan(tops[1]);
  // Part paid: amount + account + date.
  const paid = page.getByTestId('inv-lot-paid');
  await paid.getByTestId('f95-pay-part').click();
  await paid.getByLabel('Amount paid').fill('2000');
  const account = paid.getByTestId('f95-pay-account').getByRole('button').first();
  await account.click();
  await expect(page.getByTestId('f95-owed')).toHaveText('৳501');
  await page.getByTestId('inv-save-lot').click();
  await expect.poll(() => payBodies.length, { timeout: 20_000 }).toBe(1);
  expect(lotBodies).toHaveLength(1);
  expect(lotBodies[0].p_lot.items).toHaveLength(1);
  expect(lotBodies[0].p_lot.items[0]).toMatchObject({ qty: 2, unit_price_foreign: '1250.50', expiry_date: '2027-03-01' });
  expect(payBodies[0].p_lot_id).toBe(FAKE_LOT);
  expect(payBodies[0].p_rows).toHaveLength(1);
  expect(payBodies[0].p_rows[0].amount).toBe(2000);
  expect(payBodies[0].p_rows[0].account_id).not.toBe('');
});

test('Paid in full pays the landed total; Pay later saves no payment row (Save answered in the browser)', async ({ page }) => {
  test.setTimeout(120_000);
  const payBodies: { p_rows: { amount: number }[] }[] = [];
  let lots = 0;
  await page.route(/\/rest\/v1\/rpc\/inventory_save_lot(\?|$)/, (route) => {
    lots += 1;
    return json(route, FAKE_LOT);
  });
  await page.route(/\/rest\/v1\/rpc\/money_set_lot_payments(\?|$)/, (route) => {
    payBodies.push(route.request().postDataJSON());
    return json(route, { landed: 0, owed: 0, rows: [], supplier_payments: [] });
  });
  await openNewLot(page, 1440);
  await addBySearch(page, units[1]);
  await page.getByTestId('inv-item').getByLabel(/Buying price per/).fill('600');
  await page.getByTestId('inv-add-other-cost').click();
  await page.getByLabel('Other cost amount').fill('150');
  await expect(page.getByTestId('f95-landed')).toHaveText('৳750');
  await page.getByTestId('f95-pay-full').click();
  // Fix 166: the amount shows in the summary ("Paid to"), not under the button.
  await expect(page.getByTestId('f95-paid')).toHaveText('৳750');
  await expect(page.getByTestId('f95-owed')).toHaveText('৳0');
  await page.getByTestId('inv-save-lot').click();
  await expect.poll(() => payBodies.length, { timeout: 20_000 }).toBe(1);
  expect(payBodies[0].p_rows.map((r) => r.amount)).toEqual([750]);

  // Pay later: the lot is saved, no payment call (nothing to change).
  await openNewLot(page, 1440);
  await addBySearch(page, units[1]);
  await page.getByTestId('inv-item').getByLabel(/Buying price per/).fill('600');
  await page.getByTestId('f95-pay-later').click();
  await page.getByTestId('inv-save-lot').click();
  await expect.poll(() => lots, { timeout: 20_000 }).toBe(2);
  expect(payBodies).toHaveLength(1);
});

/* ------------------------------------------------------------ screens */

test('Screens: New lot at 1440 and 390 (dark and light), Inventory page at 1440 and 390 (dark); one orange element each', async ({ page }) => {
  test.setTimeout(240_000);
  await madeUpSuppliers(page);
  for (const theme of ['dark', 'light'] as const) {
    for (const width of [1440, 390]) {
      await openNewLot(page, width, theme);
      await page.getByTestId('inv-supplier').click();
      await page.getByTestId('f95-supplier-option').filter({ hasText: SYDNEY.name }).click();
      await addBySearch(page, units[2]);
      await page.getByTestId('inv-item').first().getByLabel(/Buying price per/).fill('520');
      await addBySearch(page, units[3]);
      await page.getByTestId('inv-item').first().getByLabel(/Buying price per/).fill('1100');
      await page.getByTestId('inv-item').first().getByLabel(/One more/).click();
      await addBySearch(page, units[4]);
      await page.getByRole('button', { name: '+ Customs' }).click();
      await page.getByLabel('Other cost amount').fill('900');
      await page.getByTestId('f95-pay-part').click();
      await page.getByTestId('inv-lot-paid').getByLabel('Amount paid').fill('1500');
      await page.getByLabel('Search product to add').blur();
      expect(await orangeCount(page), 'Save lot is the only orange element').toBe(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/new-lot-${width}-${theme}.png`, fullPage: true });
    }
  }
  // The Inventory page shows the real suppliers (read only).
  await page.unroute(SUPPLIERS_READ);
  await page.unroute(SUPPLIERS_OVERVIEW);
  // Init scripts add up and the last one sets the theme: dark goes last.
  await page.addInitScript(() => {
    try {
      localStorage.setItem('theme', 'dark');
    } catch {
      /* the page falls back to the system theme */
    }
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width > 900 ? 1000 : 844 });
    await page.goto('/admin?tab=inventory');
    await expect(page.getByTestId('inv-lots')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('inv-stat-units')).not.toHaveText('—');
    await expect(page.getByTestId('inv-stat-value')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('inv-stat-owed')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('inv-mode-note')).toHaveText(/Mode: (On|Off)/);
    expect(await orangeCount(page), '+ New lot is the only orange element').toBe(1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/inventory-${width}-dark.png`, fullPage: true });
  }
});
