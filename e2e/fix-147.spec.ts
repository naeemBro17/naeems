import { mkdirSync, readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 147.
// Part A2: the phone Customer page no longer shows how many orders the
// customer placed or how much they bought (Naeem sends screenshots of it to
// customers). "Customer since" stays. Read only: nothing is saved.
// Part B: deleting or lowering a payment never leaves a "Back to the
// customer's wallet" line behind. Tested in e2e/sql/fix-147.sql: made-up
// orders, one transaction that is always rolled back.

const SHOTS = 'reports/fix-147-screens';

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test('Customer page at 390px: no orders / bought line, "Customer since" and the buttons stay', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route(/\/rest\/v1\/rpc\/admin_customer_wallets/, (route) => route.fulfill({ json: [] }));
  await useSessionInPage(page, admin);
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/admin?tab=customers&cshow=due');
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    const rows = page.getByTestId('customer-row');
    await expect(rows.first()).toBeVisible({ timeout: 30_000 });
    await rows.first().click();
    await expect(page.getByTestId('customer-page')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('customer-order').first()).toBeVisible({ timeout: 20_000 });

    const facts = page.getByTestId('customer-facts');
    await expect(facts).toHaveCount(1);
    const text = (await facts.innerText()).trim();
    expect(text).not.toMatch(/bought/i);
    expect(text).not.toMatch(/\d+\s+orders?\b/i);
    expect(text).toMatch(/^(Customer since .+)?$/);
    await expect(page.getByTestId('customer-amount').first()).toBeVisible();
    await expect(page.getByTestId('customer-actions')).toBeVisible();
    await expect(page.getByTestId('customer-stats')).toHaveCount(0);

    await page.screenshot({ path: `${SHOTS}/customer-page-390-${theme}.png` });
  }
});

test('database: delete / edit / cancel undo the wallet part of a payment, or the change is refused (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const migration = readFileSync('supabase/migration-090-fix147-payment-wallet-leftover.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-147.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(22);
});
