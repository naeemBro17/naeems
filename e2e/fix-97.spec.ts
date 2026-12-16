import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';

// Fix 97: "remember my place" on slow phones, and coming back to the same
// place after the phone threw the app away.
//
// The live shop is never changed: the tests only READ a real lot that
// several orders took units from (the same approach as Fix 96), open an
// order page without saving anything, and write only this browser's own
// localStorage. No real order is created, Inventory mode is never touched,
// Storage pictures are placeholders (./fixtures).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

let admin: TestSession;

test.beforeAll(async () => {
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

interface SaleRow {
  orders: { order_number: string } | null;
  lot_items: { lot_id: string; lots: { kind: string } | null } | null;
}

/** A real lot (not the opening stock) that several orders took units from (read only). */
async function realLotWithSales(): Promise<string> {
  const res = await select<SaleRow[]>(admin.accessToken, 'order_item_lots?select=orders(order_number),lot_items(lot_id,lots(kind))&order=seq.desc&limit=400');
  const byLot = new Map<string, Set<string>>();
  for (const r of res.data ?? []) {
    if (!r.lot_items?.lots || r.lot_items.lots.kind === 'opening' || !r.orders) continue;
    const set = byLot.get(r.lot_items.lot_id) ?? new Set<string>();
    set.add(r.orders.order_number);
    byLot.set(r.lot_items.lot_id, set);
  }
  const ranked = [...byLot.entries()].sort((a, b) => b[1].size - a[1].size);
  const pick = ranked.find(([, orders]) => orders.size >= 3 && orders.size <= 25) ?? ranked[0];
  if (!pick) throw new Error('no lot with sales on the live shop');
  return pick[0];
}

/** Every database read waits `ms` before it goes out: a slow phone network. */
async function slowDatabase(page: Page, ms: number): Promise<void> {
  await page.route(/\/rest\/v1\//, async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fallback();
  });
}

const scrollY = (page: Page): Promise<number> => page.evaluate(() => window.scrollY);

let lotId: string | null = null;

test('Slow data: Back from an order chip puts the Lot page where it was', async ({ page }) => {
  test.setTimeout(150_000);
  lotId = lotId ?? (await realLotWithSales());
  await page.setViewportSize({ width: 390, height: 800 });
  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=inventory&inv=lot&lot=${lotId}`);
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('f96-moves-sold').click();
  await expect(page.getByTestId('f96-move-order').first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(500);
  const before = await scrollY(page);
  expect(before).toBeGreaterThan(200);

  // The chip nearest the middle of the screen (it is on show, no scrolling needed).
  const chip = page.getByTestId('f96-move-order').last();
  await chip.click();
  await expect(page).toHaveURL(/\/admin\/orders\//);
  await expect(page.getByTestId('order-item-lot-link').first()).toBeVisible({ timeout: 30_000 });

  await slowDatabase(page, 1500);
  await page.goBack();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('f96-move-order').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const after = await scrollY(page);
  console.log(`[fix-97] slow lot page: before ${before}px, after Back ${after}px`);
  expect(Math.abs(after - before), `before ${before}, after ${after}`).toBeLessThanOrEqual(20);
});

const SEARCH = 'Search lot, supplier or product';

/** The Inventory lots list, scrolled down to a lot; returns that lot's link index and the scroll. */
async function scrolledInventory(page: Page): Promise<{ index: number; before: number }> {
  await page.setViewportSize({ width: 390, height: 800 });
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=inventory');
  const links = page.getByTestId('inv-lot-link');
  await expect(links.first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('inv-filter-all').click();
  await page.getByPlaceholder(SEARCH).fill('L-');
  await expect(links.first()).toBeVisible();
  const count = await links.count();
  test.skip(count < 6, 'Too few lots to scroll.');
  const index = Math.min(count - 1, 8);
  await links.nth(index).scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const before = await scrollY(page);
  expect(before).toBeGreaterThan(100);
  return { index, before };
}

test('Inventory list on a slow network: search, filter and scroll are back after opening a lot and going Back', async ({ page }) => {
  test.setTimeout(150_000);
  const { index, before } = await scrolledInventory(page);
  await page.getByTestId('inv-lot-link').nth(index).click();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await slowDatabase(page, 1500);
  await page.goBack();
  await expect(page.getByTestId('inv-lot-link').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByPlaceholder(SEARCH)).toHaveValue('L-');
  await expect(page.getByTestId('inv-filter-all')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => scrollY(page), { timeout: 15_000 }).toBeGreaterThan(before - 20);
  await page.waitForTimeout(800);
  expect(Math.abs((await scrollY(page)) - before)).toBeLessThanOrEqual(20);
});

test('Reload (the phone dropping the tab): the list comes back at the same scroll, search and filter', async ({ page }) => {
  test.setTimeout(150_000);
  const { before } = await scrolledInventory(page);
  await page.reload();
  await expect(page.getByTestId('inv-lot-link').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByPlaceholder(SEARCH)).toHaveValue('L-');
  await expect.poll(() => scrollY(page), { timeout: 15_000 }).toBeGreaterThan(before - 20);
  expect(Math.abs((await scrollY(page)) - before)).toBeLessThanOrEqual(20);
});

test('A finger on a list row still scrolls the page after a slow Back, and nothing pulls it back', async ({ page }) => {
  test.setTimeout(150_000);
  const { index, before } = await scrolledInventory(page);
  await page.getByTestId('inv-lot-link').nth(index).click();
  await expect(page.getByTestId('f96-lot-view')).toBeVisible({ timeout: 30_000 });
  await slowDatabase(page, 1500);
  await page.goBack();
  await expect(page.getByTestId('inv-lot-link').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => scrollY(page), { timeout: 15_000 }).toBeGreaterThan(before - 20);

  // Drag upwards with a finger resting on a lot row: the page moves down.
  const swipe = async (): Promise<void> => {
    const box = await page.getByTestId('inv-lot-link').nth(index).boundingBox();
    if (!box) throw new Error('lot row not on screen');
    const x = box.x + box.width / 2;
    const y = Math.max(200, Math.min(box.y + box.height / 2, 600));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 12; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 12 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.waitForTimeout(400);
  };
  const start = await scrollY(page);
  await swipe();
  const afterUp = await scrollY(page);
  expect(afterUp, 'the page scrolls with a finger on a lot row').not.toBe(start);
  // The finger wins: nothing pulls the page back to the old spot.
  await page.waitForTimeout(1500);
  expect(Math.abs((await scrollY(page)) - afterUp)).toBeLessThanOrEqual(2);
});
