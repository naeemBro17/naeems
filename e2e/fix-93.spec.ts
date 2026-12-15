import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 93: merging a product that was sold without stock into a product
// whose lot has that unit fills the line from the lot at once (stock 0,
// the sale's cost from the lot), and the merged product's photos are kept.
// The database rules run in e2e/sql/fix-93.sql (one transaction, always
// rolled back, made-up products only). The summary the admin sees after a
// merge is checked in e2e/fix-72-8.spec.ts and src/lib/productMerge.test.ts.

test('Merge: a sold-without-stock line is filled from the kept product\'s lot, photos kept (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after it has been run.
  const migration = readFileSync('supabase/migration-087-fix93-merge-photos-shortfalls.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-93.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(11);
});
