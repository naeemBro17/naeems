import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Batch 53: the glass clock that always fits, honest courier + COD fees in
// profit, and the glass Account page.
//
// The live shop is never changed. The database rules run in
// e2e/sql/batch-53.sql against today's live functions (Batch 61: no old migration is replayed) inside
// ONE transaction that is always rolled back. The screens answer the one
// new database answer they need (order_profit's courier label) in the
// browser, with the numbers the migration gives (checked in that
// transaction), so nothing needs the SQL to have been run.

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/batch-53-screens';

let admin: TestSession;
let customer: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  customer = await passwordSession(E2E_EMAIL, E2E_PASSWORD);
});

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(page: Page, theme: 'light' | 'dark', width: number, session: TestSession, path: string): Promise<void> {
  await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
  await useSessionInPage(page, session);
  await page.goto(path);
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
}

/* ------------------------------------------------------ the database rules */

test('database: payout split, labels, expected fee, guard, Money unchanged (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const fill = (s: string) => s.replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const before = fill(readFileSync('e2e/sql/batch-53-before.sql', 'utf8'));
  const tests = fill(readFileSync('e2e/sql/batch-53.sql', 'utf8'));
  // Fix 156: one snapshot for the whole run, so a real order that changes
  // while this runs cannot move the shop totals the checks compare.
  const output = await runSql(`BEGIN ISOLATION LEVEL REPEATABLE READ;\n${before}\n${tests}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(21);
});

/* ------------------------------------------------------- Part 1: the hero */

// Batch 75 Part 2: the glass clock was taken off the hero card; the
// greeting and date fill it instead.
const HERO_WIDTHS = [320, 360, 390, 430, 1280];

for (const theme of ['light', 'dark'] as const) {
  test(`admin home hero (${theme}): no clock, the greeting fits the card at 320–430 px and 1280 px`, async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, theme, HERO_WIDTHS[0], admin, '/admin');
    // Fix 166 Part C: the owner's greeting and date (.n66-hi) open the new
    // Home's first row; that row is the card they must fit in.
    await expect(page.locator('.n66-hi__name')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('admin-clock')).toHaveCount(0);
    for (const width of HERO_WIDTHS) {
      await page.setViewportSize({ width, height: width > 1000 ? 900 : 844 });
      const fit = await page.evaluate(() => {
        const hero = (document.querySelector('[data-testid="dashboard"] .n66-row1') as HTMLElement).getBoundingClientRect();
        const text = (document.querySelector('.n66-hi') as HTMLElement).getBoundingClientRect();
        return { heroLeft: hero.left, heroRight: hero.right, textLeft: text.left, textRight: text.right };
      });
      expect(fit.textLeft, `at ${width} px the greeting starts inside the card`).toBeGreaterThanOrEqual(fit.heroLeft);
      expect(fit.textRight, `at ${width} px the greeting ends inside the card`).toBeLessThanOrEqual(fit.heroRight + 0.5);
      if (width < 1000) await noSidewaysScroll(page);
      await page.locator('[data-testid="dashboard"] .n66-row1').screenshot({ path: `${SHOTS}/${theme}-hero-${width}.png` });
    }
  });
}

/* ---------------------------------------------- Part 2: the Profit card */

/** order_profit as the Batch 53 SQL answers it (the same numbers the
 *  rolled-back database test checks; NM-3324's payout held one parcel). */
const PROFIT: Record<string, Record<string, unknown>> = {
  'NM-3917': { status: 'delivered', costed: true, sale: 870, cost: 575, provisional: 0, delivery: 130, courier: 114, courier_known: true, courier_kind: 'share', courier_charge: 105, cod_fee: 9, bill_paid_separately: 0, profit: 311, margin: 35.7, counted_at: '2026-11-18T20:35:12Z', filled_adjustments: 0 },
  'NM-3319': { status: 'delivered', costed: true, sale: 2050, cost: 1590, provisional: 0, delivery: 0, courier: 64, courier_known: false, courier_kind: 'expected', courier_charge: 64, cod_fee: 0, bill_paid_separately: 0, profit: 396, margin: 19.3, counted_at: '2026-11-04T14:37:56Z', filled_adjustments: 0 },
  'NM-1639': { status: 'delivered', costed: true, sale: 1300, cost: 860, provisional: 0, delivery: 0, courier: 0, courier_known: true, courier_kind: 'none', courier_charge: 0, cod_fee: 0, bill_paid_separately: 0, profit: 440, margin: 33.8, counted_at: '2026-10-06T09:52:51Z', filled_adjustments: 0 },
};
const LABELS: [string, string, string | null][] = [
  ['NM-3324', 'From Steadfast', null],
  ['NM-3917', 'Share of payout', null],
  ['NM-3319', 'Expected', 'Waiting for Steadfast payout'],
  ['NM-1639', 'No courier', null],
];

for (const [orderNumber, label, note] of LABELS) {
  test(`order ${orderNumber}: the courier + COD fee says "${label}" (small, grey, not orange)`, async ({ page }) => {
    test.setTimeout(90_000);
    let calls = 0;
    await page.route(/\/rest\/v1\/rpc\/order_profit/, async (route) => {
      calls += 1;
      const fixed = PROFIT[orderNumber];
      if (fixed) return json(route, fixed);
      // A payout with one parcel: the live numbers, plus the label.
      const res = await route.fetch();
      return json(route, { ...((await res.json()) as Record<string, unknown>), courier_kind: 'exact' });
    });
    await open(page, 'light', 390, admin, `/admin/orders/${orderNumber}`);
    // Fix 167: Profit opens on a tap.
    await page.getByTestId('order-profit-toggle').click({ timeout: 30_000 });
    const tag = page.getByTestId('order-profit-courier-tag');
    await expect(tag).toHaveText(label, { timeout: 30_000 });
    if (note) await expect(page.getByTestId('order-profit-courier')).toContainText(note);
    const colour = await tag.evaluate((el) => getComputedStyle(el).color);
    const [r, g, b] = (colour.match(/\d+/g) ?? []).map(Number);
    // Fix 156: since Fix 151 the greys are warm (e.g. #665F51, a spread of
    // 21), still neutral next to orange (a spread of 186).
    expect(colour).not.toBe('rgb(255, 122, 69)');
    expect(Math.max(r, g, b) - Math.min(r, g, b), 'grey, not a colour').toBeLessThanOrEqual(30);
    if (orderNumber === 'NM-3917') {
      await expect(page.getByTestId('order-profit-courier')).toContainText('114');
      await expect(page.getByTestId('order-profit-total')).toContainText('311');
    }
    await page.getByTestId('order-profit').scrollIntoViewIfNeeded();
    await page.getByTestId('order-profit').screenshot({ path: `${SHOTS}/light-profit-${label.toLowerCase().replaceAll(' ', '-')}.png` });
    await noSidewaysScroll(page);

    if (orderNumber === 'NM-3917') {
      // 2.5: it reads the profit again when the page comes back into view…
      const before = calls;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => calls).toBeGreaterThan(before);
      // …and when the Payouts page is refreshed in another tab.
      const after = calls;
      const other = await page.context().newPage();
      await other.goto('/shop');
      await other.evaluate(() => {
        const channel = new BroadcastChannel('naeems-courier-costs');
        channel.postMessage('changed');
        channel.close();
      });
      await expect.poll(() => calls).toBeGreaterThan(after);
      await other.close();
      // No timer: nothing is read while the page just sits there.
      const idle = calls;
      await page.waitForTimeout(4000);
      expect(calls, 'no polling').toBe(idle);
    }
  });
}

/* ------------------------------------------------- Part 3: the Account page */

for (const theme of ['light', 'dark'] as const) {
  for (const width of [360, 390, 430]) {
    test(`account page at ${width} px (${theme}): soft glow background (Batch 68 layout), the list, the Pre-orders sheet`, async ({ page }) => {
      test.setTimeout(90_000);
      await open(page, theme, width, customer, '/account');
      const list = page.getByTestId('account-list');
      await expect(list).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('account-preorders')).toContainText('COMING SOON');
      await expect(page.getByText('Delivery details')).toBeVisible();
      await expect(page.getByText('My Orders')).toBeVisible();
      await expect(page.getByText('Need help?')).toBeVisible();
      await expect(page.getByText(/Welcome back|Hi, /)).toHaveCount(0);
      await page.waitForTimeout(300);
      // Glass: Batch 68 keeps blur to the two small chips at the top (Back
      // and Member since), plus the sheet while it is open.
      const blurred = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll('body *')).filter((el) => {
            const s = getComputedStyle(el);
            const f = s.backdropFilter || s.getPropertyValue('-webkit-backdrop-filter');
            const r = el.getBoundingClientRect();
            return f && f !== 'none' && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
          }).length
        );
      expect(await blurred(), 'two small blurred chips').toBeLessThanOrEqual(2);
      // Readable text: near-black / near-white on the glass.
      const label = await page.locator('.b68-li b').first().evaluate((el) => getComputedStyle(el).color);
      const lum = (label.match(/\d+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0) / 3;
      expect(theme === 'light' ? lum < 60 : lum > 200, `row text ${label}`).toBe(true);
      await noSidewaysScroll(page);
      await page.screenshot({ path: `${SHOTS}/${theme}-account-${width}.png` });

      await page.getByTestId('account-preorders').click();
      await expect(page.getByTestId('preorders-sheet')).toBeVisible();
      await page.waitForTimeout(450);
      expect(await blurred(), 'the two chips and the sheet').toBeLessThanOrEqual(3);
      await page.screenshot({ path: `${SHOTS}/${theme}-account-${width}-preorders-sheet.png` });
      await page.getByRole('button', { name: 'Got it' }).click();
      await expect(page.getByTestId('preorders-sheet')).toHaveCount(0);
    });
  }
}
