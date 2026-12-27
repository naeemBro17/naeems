import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 150: one payment spread over the customer's oldest unpaid orders.
// The database part is tested in e2e/sql/fix-150.sql: made-up customers and
// orders, one transaction that is always rolled back (migration-092 in
// front of it). Nothing is saved on the live shop.
// The screens are in e2e/fix-150-screens.spec.ts (every write is mocked).

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');

test('database: spread, choose, delete, wallet guard, Money check unchanged (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const migration = readFileSync('supabase/migration-092-fix150-customer-payments.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-150.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  // Fix 156: one snapshot for the whole run, so a real order that changes
  // while this runs cannot move the shop totals the checks compare.
  const output = await runSql(`BEGIN ISOLATION LEVEL REPEATABLE READ;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  for (const r of results ?? []) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` → ${r.detail}`}`);
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(40);
});
