import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { E2E_ADMIN_EMAIL } from './helpers/env';

// Fix 72.11: units sold without stock never come back as stock — Edit
// order (remove, reduce, raise), cancel, return and delete, for products and
// product options, with Inventory mode Off and On, website checkout and New
// order "Sell anyway", products sold in packs, and lines sold short while
// Inventory mode was Off and changed after it was switched On.
//
// The database part (e2e/sql/fix-72-11.sql) is one transaction that is
// always rolled back, with made-up products only. Inventory mode is changed
// only inside that transaction (test mode); the live shop is never touched.

test('database: units sold without stock never come back as stock (mode Off and On, product and option; one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-068-fix72-11.sql', 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-72-11.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(80);
});
