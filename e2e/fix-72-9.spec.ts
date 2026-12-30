import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';

// Fix 72.9: order date (back-dated orders), "Taken for myself", pickers
// above the phone keyboard, photo upload (AVIF, one at a time, failed tiles).
//
// The database part (e2e/sql/fix-72-9.sql) is one transaction that is always
// rolled back, with made-up products only. Inventory mode is changed only
// inside that transaction (test mode); the live shop is never touched.
// The screens run against the live shop, but every new database function is
// answered in this test browser, and any other write is blocked: nothing is
// saved to Supabase. The photo test answers the Storage upload here too.

test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

const SHOTS = 'reports/fix-72-9-screens';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/* ------------------------------------------------------------- database */

test('database: back-dated orders, Taken for myself (mode On and Off), Undo, permissions (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-067-fix72-9.sql', 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-72-9.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(30);
});

/* ---------------------------------------------------------------- helpers */

async function phone(page: Page, height = 844): Promise<void> {
  await page.setViewportSize({ width: 390, height });
}

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-390-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
}

/** Any database write no mock answered fails the test. */
async function noWrites(page: Page): Promise<string[]> {
  const blocked: string[] = [];
  await page.route(/\/rest\/v1\//, async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const isRead = method === 'GET' || method === 'HEAD' || (method === 'POST' && req.url().includes('/rpc/'));
    if (isRead) return route.fallback();
    blocked.push(`${method} ${req.url()}`);
    return route.abort();
  });
  return blocked;
}

function json(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

/** The SQL not run yet: the database does not know owner_use_can(). */
async function notRun(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/owner_use_can/, (route) =>
    json(route, { code: 'PGRST202', message: 'Could not find the function public.owner_use_can' }, 404)
  );
}

interface Calls {
  saves: Record<string, unknown>[];
  undos: Record<string, unknown>[];
  creates: Record<string, unknown>[];
}

const ENTRY_ID = '00000000-0000-4000-8000-0000000729e1';

/** The SQL run (answered here): access, cost quote, save, entries, undo. */
async function sqlRun(page: Page): Promise<Calls> {
  const calls: Calls = { saves: [], undos: [], creates: [] };
  await page.route(/\/rest\/v1\/rpc\/owner_use_can/, (route) => json(route, true));
  await page.route(/\/rest\/v1\/rpc\/owner_use_quote/, async (route) => {
    const body = route.request().postDataJSON() as { p_items: { quantity: number }[] };
    await json(
      route,
      body.p_items.map((item, i) => ({
        n: i + 1,
        units: item.quantity,
        unit: 'pcs',
        cost: 415 * item.quantity,
        enough: true,
        available_units: 9,
        missing_price: false,
        loose_needs_lots: false,
      }))
    );
  });
  await page.route(/\/rest\/v1\/rpc\/owner_use_save/, async (route) => {
    calls.saves.push(route.request().postDataJSON() as Record<string, unknown>);
    await json(route, { entry_id: ENTRY_ID, date: '2026-12-01', total_cost: 830 });
  });
  await page.route(/\/rest\/v1\/rpc\/owner_use_entries/, (route) =>
    json(route, [
      {
        entry_id: ENTRY_ID,
        write_date: '2026-11-28',
        created_at: new Date().toISOString(),
        note: 'For my skin',
        total_cost: 1245,
        created_by_username: null,
        can_undo: true,
        lines: [
          { label: 'Cetaphil Gentle Skin Cleanser', units: 1, unit: 'pcs', packs: 1, cost: 830 },
          { label: 'QV Face Moisturising Cream', units: 1, unit: 'pcs', packs: 1, cost: 415 },
        ],
      },
      {
        entry_id: '00000000-0000-4000-8000-0000000729e2',
        write_date: '2026-11-14',
        created_at: '2026-11-14T06:00:00Z',
        note: null,
        total_cost: 600,
        created_by_username: null,
        can_undo: false,
        lines: [{ label: 'Sunscreen SPF 50', units: 1, unit: 'pcs', packs: 1, cost: 600 }],
      },
    ])
  );
  await page.route(/\/rest\/v1\/rpc\/owner_use_undo/, async (route) => {
    calls.undos.push(route.request().postDataJSON() as Record<string, unknown>);
    await json(route, { entry_id: ENTRY_ID, total_cost: 1245 });
  });
  await page.route(/\/rest\/v1\/rpc\/admin_create_order_v3/, async (route) => {
    calls.creates.push(route.request().postDataJSON() as Record<string, unknown>);
    await json(route, { code: 'P0001', message: 'November 2026 is locked: an order dated in it can\'t be added, changed or deleted. Add a correction dated today with the note "correction for November 2026".' }, 400);
  });
  return calls;
}

interface LiveRow {
  id: string;
  name: string;
}

/** A live product with no options (it is added with one tap). */
async function liveProductWithoutOptions(): Promise<LiveRow> {
  const res = await select<LiveRow[]>(null, 'products_view?select=id,name&is_active=eq.true&order=name.asc&limit=60');
  const variants = await select<{ product_id: string }[]>(null, 'product_variants_view?select=product_id');
  const withOptions = new Set((variants.data ?? []).map((v) => v.product_id));
  const rows = (res.data ?? []).filter((p) => !withOptions.has(p.id) && /^[A-Za-z]/.test(p.name));
  expect(rows.length).toBeGreaterThan(0);
  return rows[0];
}

function dhakaDay(offsetDays: number): string {
  return new Date(Date.now() + 6 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/* ---------------------------------------------------- Part A + B: screens */

test('New order: before the SQL is run there is no switch and no Order date (and no error)', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  await notRun(page);
  await useSessionInPage(page, admin);
  await page.goto('/admin/orders/new');
  await expect(page.getByTestId('nord-card-customer')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('order-mode')).toHaveCount(0);
  await expect(page.getByTestId('order-date-field')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test('New order: Order date (Super Admin) — no future date, a locked month shows the lock message', async ({ page }) => {
  test.setTimeout(120_000);
  await phone(page);
  const blocked = await noWrites(page);
  const calls = await sqlRun(page);
  const product = await liveProductWithoutOptions();
  await useSessionInPage(page, admin);
  await page.goto('/admin/orders/new');
  const top = page.getByTestId('nord-card-top');
  await expect(top).toBeVisible({ timeout: 30_000 });
  // Above Customer, today by default, never later than today.
  const box = await top.boundingBox();
  const customerBox = await page.getByTestId('nord-card-customer').boundingBox();
  expect(box && customerBox && box.y < customerBox.y).toBe(true);
  const input = page.getByTestId('order-date-input');
  await expect(input).toHaveValue(dhakaDay(0));
  await expect(input).toHaveAttribute('max', dhakaDay(0));
  await shoot(page, 'new-order-top');

  await input.fill(dhakaDay(1));
  await expect(page.getByTestId('order-date-error')).toHaveText("The date can't be in the future.");

  // A back date: the order goes through admin_create_order_v3 with it.
  await input.fill(dhakaDay(-10));
  await expect(page.getByTestId('order-date-error')).toHaveCount(0);
  await expect(page.getByText('The order is saved on this day (12:00 noon).')).toBeVisible();
  await page.getByPlaceholder('Search product name', { exact: true }).fill(product.name.slice(0, 14));
  await page.getByTestId('manual-product-result').filter({ hasText: product.name }).first().click();
  await page.locator('#manual-order-customer').fill('01700000000');
  await page.getByTestId('customer-new').click();
  await page.locator('#manual-order-name').fill('E2E F729');
  await page.getByRole('button', { name: 'Facebook' }).click();
  await page.getByRole('button', { name: 'By hand' }).click();
  const address = page.locator('#manual-order-address');
  if (await address.count()) await address.fill('Test road');
  const create = page.locator('button:visible', { hasText: /^Create order$/ });
  if (await create.isEnabled()) {
    await create.click();
    await expect.poll(() => calls.creates.length).toBe(1);
    expect(calls.creates[0].p_order_date).toBe(dhakaDay(-10));
    await expect(page.getByTestId('order-date-error')).toContainText('is locked');
    await page.getByTestId('nord-card-top').scrollIntoViewIfNeeded();
    await shoot(page, 'new-order-date-locked');
  }
  expect(blocked).toEqual([]);
});

test('New order → Taken for myself: no customer parts, cost per line, summary, Save, Past entries with Undo', async ({ page }) => {
  test.setTimeout(120_000);
  await phone(page);
  const blocked = await noWrites(page);
  const calls = await sqlRun(page);
  const product = await liveProductWithoutOptions();
  await useSessionInPage(page, admin);
  await page.goto('/admin/orders/new');
  await expect(page.getByTestId('order-mode')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('radio', { name: 'For a customer' })).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('radio', { name: 'For myself' }).click();
  for (const gone of ['nord-card-customer', 'nord-card-address', 'nord-card-note', 'nord-card-pay']) {
    await expect(page.getByTestId(gone)).toHaveCount(0);
  }
  await expect(page.getByText('The products are taken on this day.')).toHaveCount(0);
  await page.getByPlaceholder('Search product name', { exact: true }).fill(product.name.slice(0, 14));
  await page.getByTestId('manual-product-result').filter({ hasText: product.name }).first().click();
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await expect(page.getByTestId('owner-line-cost')).toHaveText(/^Cost ৳\s?415 each$/);
  await expect(page.getByTestId('new-order-line-total')).toHaveText(/^৳\s?830$/);
  await expect(page.getByTestId('owner-use-summary')).toHaveText(/^Total at cost: ৳\s?830\. Stock goes down\. Cash does not change\.$/);
  // The screen's one orange button: Save (on a phone, in the bottom bar).
  const save = page.locator('button:visible', { hasText: /^Save$/ });
  await expect(save).toHaveCount(1);
  await expect(page.getByTestId('nord-dock-lead')).toContainText('Total at cost');
  await expect(save).toBeEnabled();
  await page.getByTestId('owner-use-note').fill('For my skin');
  await shoot(page, 'owner-use-form');
  await page.getByTestId('nord-card-owner').scrollIntoViewIfNeeded();
  await shoot(page, 'owner-use-summary');

  await save.click();
  await expect.poll(() => calls.saves.length).toBe(1);
  expect(calls.saves[0]).toEqual({
    p_date: dhakaDay(0),
    p_items: [{ product_id: product.id, variant_id: null, quantity: 2, sold_unit: null }],
    p_note: 'For my skin',
  });
  await expect(page.getByText(/^Saved: ৳\s?830 at cost\. Stock went down; Cash did not change\.$/)).toBeVisible();
  await expect(page.getByTestId('new-order-line')).toHaveCount(0);

  await page.getByTestId('owner-use-history-open').click();
  const sheet = page.getByTestId('owner-use-history');
  await expect(sheet.getByTestId('owner-use-entry')).toHaveCount(2);
  await expect(sheet.getByTestId('owner-use-entry').first()).toContainText('Cetaphil Gentle Skin Cleanser');
  await expect(sheet.getByTestId('owner-use-entry').nth(1).getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await page.waitForTimeout(300);
  await shoot(page, 'owner-use-past-entries');
  await sheet.getByRole('button', { name: 'Undo' }).click();
  const confirm = page.getByRole('dialog', { name: 'Undo this entry?' });
  await expect(confirm).toBeVisible();
  await shoot(page, 'owner-use-undo-confirm');
  await confirm.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => calls.undos.length).toBe(1);
  expect(calls.undos[0]).toEqual({ p_entry_id: ENTRY_ID });
  await expect(page.getByText('Undone: the stock is back and the expense is removed')).toBeVisible();
  expect(blocked).toEqual([]);
});

test('Edit order: Order date above Customer and address (Super Admin)', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  await sqlRun(page);
  const latest = await select<{ order_number: string }[]>(admin.accessToken, 'orders?select=order_number&order=created_at.desc&limit=1');
  const number = latest.data?.[0]?.order_number;
  test.skip(!number, 'No order to open.');
  await useSessionInPage(page, admin);
  await page.goto(`/admin/orders/${number}/edit`);
  const field = page.getByTestId('order-date-field');
  await expect(field).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('order-date-input')).toHaveAttribute('max', dhakaDay(0));
  await page.getByTestId('order-date-input').fill(dhakaDay(2));
  await expect(page.getByTestId('order-date-error')).toHaveText("The date can't be in the future.");
  await shoot(page, 'edit-order-date');
  expect(blocked).toEqual([]);
});

/* ------------------------------------------------ Part C: keyboard pickers */

test.describe('pickers above the phone keyboard', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('Division and District: after typing "dhaka" the results sit above the keyboard and a tap picks one', async ({ page }) => {
    test.setTimeout(120_000);
    await phone(page);
    const blocked = await noWrites(page);
    await notRun(page);
    await useSessionInPage(page, admin);
    await page.goto('/admin/orders/new');
    await expect(page.getByTestId('nord-card-customer')).toBeVisible({ timeout: 30_000 });
    await page.locator('#manual-order-customer').fill('01700000000');
    await page.getByTestId('customer-new').click();

    for (const [field, placeholder] of [
      ['#manual-order-division', 'Search division...'],
      ['#manual-order-district', 'Search district...'],
    ] as const) {
      await page.locator(field).scrollIntoViewIfNeeded();
      await page.locator(field).click();
      const search = page.getByPlaceholder(placeholder);
      await search.tap();
      // The keyboard takes the lower half of the screen.
      await phone(page, 420);
      await search.fill('dhaka');
      const panel = page.locator('.sheet-panel--kb');
      await expect(panel).toBeVisible();
      const row = page.locator('.picker-sheet__row', { hasText: /^Dhaka$/ }).first();
      await expect(row).toBeVisible();
      const rowBox = await row.boundingBox();
      const panelBox = await panel.boundingBox();
      expect(rowBox && rowBox.y >= 0 && rowBox.y + rowBox.height <= 420).toBe(true);
      expect(panelBox && panelBox.y >= 0 && panelBox.y + panelBox.height <= 421).toBe(true);
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${SHOTS}/picker-${field.includes('division') ? 'division' : 'district'}-keyboard-390x420.png` });
      await row.tap();
      await expect(panel).toHaveCount(0);
      await phone(page);
    }
    await expect(page.locator('#manual-order-division')).toContainText('Dhaka');
    await expect(page.locator('#manual-order-district')).toContainText('Dhaka');
    expect(blocked).toEqual([]);
  });
});

/* -------------------------------------------------------- Part D: photos */

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

test('Add product: an AVIF is accepted; a photo that cannot be opened stays as a failed tile, the good one stays added', async ({ page }) => {
  test.setTimeout(120_000);
  await phone(page);
  const blocked = await noWrites(page);
  // The upload is answered here: nothing reaches Storage.
  const uploads: string[] = [];
  await page.route(/\/storage\/v1\/object\/(?!public\/|sign\/|list\/|info\/)/, async (route) => {
    const method = route.request().method();
    if (method !== 'POST' && method !== 'PUT') return route.fallback();
    uploads.push(route.request().url());
    await json(route, { Key: 'product-images/test', Id: 'e2e' });
  });
  await useSessionInPage(page, admin);
  await page.goto('/admin/products/new');
  await expect(page.getByText('JPG, PNG, WebP or AVIF, max 10MB each')).toBeVisible({ timeout: 30_000 });
  const input = page.getByLabel('Choose product image files');
  await expect(input).toHaveAttribute('accept', /image\/avif/);

  // An AVIF file name is no longer refused at the door.
  await input.setInputFiles([{ name: '71O25-v0y0L._AC_SL1500_.avif', mimeType: 'image/avif', buffer: Buffer.from('not really a photo') }]);
  await expect(page.getByText(/is not a JPG/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove image 1' }).click({ force: true });

  await input.setInputFiles([
    { name: 'good.png', mimeType: 'image/png', buffer: TINY_PNG },
    { name: 'IMG_0042.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not a photo this browser can open') },
  ]);
  await page.locator('#pf-name').fill('E2E F729 photo test');
  await page.locator('#pf-retail').fill('100');
  await page.locator('button:visible', { hasText: /^Add product$/ }).first().click();

  const failed = page.getByTestId('image-uploader-failed');
  await expect(failed).toHaveCount(1, { timeout: 30_000 });
  // Fix 167: "Upload failed", the reason, Try again and the ×.
  await expect(failed).toContainText('Upload failed');
  await expect(failed.getByTestId('image-uploader-try-again')).toHaveAttribute('aria-label', 'Try adding IMG_0042.HEIC again');
  await expect(failed).toContainText('This photo is in iPhone HEIC format. Open it and share it as JPG, then add it again.');
  await expect(page.getByText('1 photo could not be added. Tap it to try again.')).toBeVisible();
  // The good photo was uploaded (answered here) and stays as a normal tile.
  expect(uploads.length).toBe(2);
  await expect(page.getByTestId('image-uploader-item')).toHaveCount(1);
  await failed.scrollIntoViewIfNeeded();
  await shoot(page, 'photo-failed-tile');

  await failed.getByTestId('image-uploader-remove-failed').click();
  await expect(failed).toHaveCount(0);
  await expect(page.getByText('1 photo could not be added. Tap it to try again.')).toHaveCount(0);
  expect(blocked).toEqual([]);
});
