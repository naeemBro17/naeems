import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, rpc, select, useSessionInPage, type TestSession } from './helpers/api';

// Fix 102: the compact Lot view and the Edit / New lot look (no side
// stripes, clear fields in dark mode, Products as cards with a NEW tag and a
// one-time flash). Look only: nothing is saved. The Lot view READS one real
// lot; its payments are answered in the browser. Storage pictures are
// placeholders (./fixtures). Screens go to reports/fix-102-screens/.

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-102-screens';
const THEMES = ['dark', 'light'] as const;
const WIDTHS = [1280, 390] as const;

interface Unit {
  product_id: string;
  variant_id: string | null;
  product_name: string;
  option_label: string | null;
  is_active: boolean;
  pack_size: number;
}

let admin: TestSession;
let units: Unit[] = [];
let lotId = '';

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  const res = await rpc<Unit[]>(admin.accessToken, 'inventory_stock_units');
  units = (res.data ?? []).filter((u) => u.is_active && u.option_label === null && Number(u.pack_size) === 1);
  const lots = await select<{ id: string }[]>(admin.accessToken, 'lots?select=id&kind=neq.opening&order=lot_date.desc&limit=1');
  lotId = lots.data?.[0]?.id ?? '';
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function open(page: Page, path: string, width: number, theme: 'dark' | 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width > 900 ? 900 : 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await useSessionInPage(page, admin);
  await page.goto(path);
}

/** The lot's payments answered in the browser (nothing is read or saved). */
async function payments(page: Page, withRows: boolean): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/money_lot_payments(\?|$)/, (route: Route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify(
        withRows
          ? { landed: 3000, owed: 1200, rows: [{ id: 'p1', account_id: 'a1', account: 'Bank', amount: 1800, date: '2026-12-01' }], supplier_payments: [] }
          : { landed: 3000, owed: 3000, rows: [], supplier_payments: [] }
      ),
    })
  );
}

/** Checks by eye made into numbers: no side stripe on any section, one orange thing at most. */
async function looks(page: Page, scope: string): Promise<{ stripes: number; orange: number }> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { stripes: -1, orange: -1 };
    const stripes = Array.from(root.querySelectorAll('.f95-sec')).filter((el) => {
      const c = getComputedStyle(el, '::before').content;
      return c !== 'none' && c !== 'normal';
    }).length;
    let orange = 0;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (getComputedStyle(el).backgroundColor.replace(/\s/g, '') === 'rgb(255,122,69)') orange += 1;
    }
    return { stripes, orange };
  }, scope);
}

test('Lot view: four tiles, two columns at 1280, no stripes, label and value close together (with and without payments)', async ({ page }) => {
  test.setTimeout(180_000);
  test.skip(!lotId, 'No lot on the live shop.');
  for (const withRows of [true, false]) {
    await payments(page, withRows);
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await open(page, `/admin?tab=inventory&inv=lot&lot=${lotId}`, width, theme);
        await expect(page.getByTestId('f102-tiles')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('lot-owed')).toBeVisible();
        const seen = await looks(page, '[data-testid="f96-lot-view"]');
        expect(seen.stripes, 'no coloured side stripe').toBe(0);
        expect(seen.orange, 'Pay now is the one orange thing').toBe(1);
        if (width === 1280) {
          const widest = await page.locator('.f102-view .f96-row').evaluateAll((rows) =>
            Math.max(
              0,
              ...rows.map((row) => {
                const k = row.querySelector('.f96-k')?.getBoundingClientRect();
                const v = row.querySelector('.f96-v')?.getBoundingClientRect();
                return k && v ? v.right - k.left : 0;
              })
            )
          );
          expect(widest, 'label and value at most about 500 px apart').toBeLessThanOrEqual(560);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, 'nothing overflows sideways').toBeLessThanOrEqual(1);
        await page.screenshot({ path: `${SHOTS}/lot-view-${withRows ? 'paid' : 'no-payments'}-${width}-${theme}.png`, fullPage: true });
      }
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('New lot: empty, then two products just added (NEW on both, the newest flashes once); fields lighter than the card in dark mode', async ({ page }) => {
  test.setTimeout(240_000);
  const [first, second] = [units[0], units.find((u) => u.product_id !== units[0]?.product_id && !u.product_name.includes(units[0].product_name.slice(0, 10)))];
  test.skip(!first || !second, 'Not enough products.');
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await open(page, '/admin?tab=inventory&inv=new', width, theme);
      const search = page.getByLabel('Search product to add');
      await expect(search).toBeVisible({ timeout: 30_000 });
      const seen = await looks(page, 'section.inv');
      expect(seen.stripes, 'no coloured side stripe').toBe(0);
      if (theme === 'dark') {
        const [field, card] = await search.evaluate((el) => {
          const sec = el.closest('.f95')?.querySelector('.f95-sec:not(.f102-products)');
          return [getComputedStyle(el).backgroundColor, sec ? getComputedStyle(sec).backgroundImage + getComputedStyle(sec).backgroundColor : ''];
        });
        expect(field, 'the field has its own lighter colour').toBe('rgb(31, 38, 51)');
        expect(card).not.toContain('rgb(31, 38, 51)');
      }
      await page.screenshot({ path: `${SHOTS}/new-lot-empty-${width}-${theme}.png`, fullPage: true });

      for (const unit of [first!, second!]) {
        await search.fill(unit.product_name.slice(0, 24));
        await page.getByTestId('inv-picker').getByTestId('inv-picker-row').filter({ hasText: unit.product_name }).first().click();
        await expect(search).toHaveValue('');
      }
      const items = page.getByTestId('inv-item');
      await expect(items).toHaveCount(2);
      await expect(items.locator('.f102-new')).toHaveCount(2);
      // The name keeps a readable width and the card stays inside its tray.
      const fit = await items.nth(0).evaluate((card) => {
        const name = card.querySelector('.f102-pcard__name')?.getBoundingClientRect().width ?? 0;
        const tray = card.closest('.f102-tray')?.getBoundingClientRect();
        const box = card.getBoundingClientRect();
        return { name, inside: tray ? box.right <= tray.right + 1 : false };
      });
      expect(fit.name, 'product name is not squeezed').toBeGreaterThanOrEqual(120);
      expect(fit.inside, 'the card fits inside the tray').toBe(true);
      await expect(items.nth(0)).toHaveClass(/is-flash/);
      await expect(items.nth(1)).not.toHaveClass(/is-flash/);
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/lot-form-2-products-flash-${width}-${theme}.png`, fullPage: true });
      // Once only: the class goes after 1.6 s and does not come back.
      await expect(items.nth(0)).not.toHaveClass(/is-flash/, { timeout: 3_000 });
      await page.waitForTimeout(800);
      await expect(page.locator('.f102-pcard.is-flash')).toHaveCount(0);
      expect((await looks(page, 'section.inv')).orange, 'Save lot is the one orange thing').toBeLessThanOrEqual(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'nothing overflows sideways').toBeLessThanOrEqual(1);
    }
  }
});

test('Edit lot: a real lot opens with its products as cards, fields clear in dark mode', async ({ page }) => {
  test.setTimeout(180_000);
  test.skip(!lotId, 'No lot on the live shop.');
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      await open(page, `/admin?tab=inventory&inv=edit&lot=${lotId}`, width, theme);
      await expect(page.getByTestId('inv-item').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('f102-tray')).toBeVisible();
      await expect(page.locator('.f102-new')).toHaveCount(0);
      expect((await looks(page, 'section.inv')).stripes, 'no coloured side stripe').toBe(0);
      await page.screenshot({ path: `${SHOTS}/edit-lot-${width}-${theme}.png`, fullPage: true });
    }
  }
});
