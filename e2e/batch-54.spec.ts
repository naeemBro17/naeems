import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Batch 54: "Merge old data" on a customer's page.
//
// The live shop is never changed. The database rules run in
// e2e/sql/batch-54.sql against today's live functions (Batch 61: no old migration is replayed) inside
// ONE transaction that is always rolled back. Fix 179: the customer page
// no longer has the "Kaarbar import" row, so the screen tests that opened
// it (Merge old data, another customer's statement, the due box) are gone.

test.describe.configure({ mode: 'serial' });
test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD, 'Needs the test accounts in .env.e2e.');
test.use({ serviceWorkers: 'block' });

/* ------------------------------------------------------ the database rules */

test('database: Super Admin + password, items then bills in one call (all or nothing), linked to the customer, history only, undo keeps locked months and products (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const tests = readFileSync('e2e/sql/batch-54.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${tests}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});
