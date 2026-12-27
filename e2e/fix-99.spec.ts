import { mkdirSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 99: the Balance check counts paisa rounding as its own line.
//
// The live shop is never changed:
//   - the database rule runs in e2e/sql/fix-99.sql (made-up lots and
//     orders, one transaction that is always rolled back);
//   - the screens only read the Money page (opening it writes today's
//     Balance check row, as it does for Naeem).

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-99-screens';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test('database: crumbs from sub-paisa unit costs go into "rounding", the difference stays ৳0.00 (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // Fix 156: migration-089 is live, and Fix 154 (migration-094) replaced
  // money_position after it. Replaying 089 here put back the older
  // money_position, which does not know expenses paid in advance, so the
  // test saw a false difference (−৳7,000 on 28 Dec 2026). The live
  // functions are tested as they are.
  const script = readFileSync('e2e/sql/fix-99.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(14);
});

async function openMoney(page: Page, width: number, theme: 'dark' | 'light'): Promise<void> {
  await page.setViewportSize({ width, height: width > 900 ? 1000 : 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=money');
  await expect(page.getByTestId('money-check')).toBeVisible({ timeout: 30_000 });
}

test('Screens: Balance check shows a grey "Paisa rounding" line (live numbers), at 390 and 1280, dark and light', async ({ page }) => {
  test.setTimeout(240_000);
  for (const theme of ['dark', 'light'] as const) {
    for (const width of [390, 1280]) {
      await openMoney(page, width, theme);
      const check = page.getByTestId('money-check');
      const line = check.getByTestId('money-check-rounding');
      await expect(line).toHaveText(/^Paisa rounding −?৳\d+\.\d{2}$/);
      // Grey like the other helper text, never orange.
      const own = await line.evaluate((el) => getComputedStyle(el).color);
      const muted = await check.getByTestId('money-check-explain').evaluate((el) => getComputedStyle(el).color);
      expect(own).toBe(muted);
      const text = (await line.textContent()) ?? '';
      const help = check.getByTestId('money-check-rounding-help');
      if (/৳0\.00$/.test(text)) await expect(help).toHaveCount(0);
      else await expect(help).toHaveText('Tiny rounding from splitting costs. This is normal.');
      // The existing words stay.
      await expect(check.getByTestId('money-check-explain')).toContainText('Green means nothing is missing.');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
      await check.scrollIntoViewIfNeeded();
      await check.screenshot({ path: `${SHOTS}/balance-check-${width}-${theme}.png` });
      if (width === 390) {
        await check.getByRole('button', { name: 'Show the sums' }).click();
        await expect(check.getByTestId('money-check-sums')).toContainText('Paisa rounding');
        await check.screenshot({ path: `${SHOTS}/balance-check-sums-${width}-${theme}.png` });
      }
    }
  }
});
