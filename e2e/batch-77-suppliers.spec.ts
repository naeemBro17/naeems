import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { E2E_ADMIN_EMAIL, E2E_EMAIL } from './helpers/env';

// Batch 77: Pay supplier and Delete a supplier payment, tested on the
// database (e2e/sql/batch-77-suppliers.sql; run here since Fix 84). One
// transaction that is always rolled back, with a made-up supplier and
// product only, against today's live functions (migration-077 is on the
// live database). No screen is driven, so there is no browser part.

test.skip(!E2E_ADMIN_EMAIL || !E2E_EMAIL, 'Needs the test accounts in .env.e2e.');

type Check = { name: string; ok: boolean; detail: string };

test('database: pay a supplier over two lots, delete the payment, overpayment, refusals, balance check (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const script = readFileSync('e2e/sql/batch-77-suppliers.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${script}`);
  const results = rowResult<Check[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});
