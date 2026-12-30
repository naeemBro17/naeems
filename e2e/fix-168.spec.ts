import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 168: the table that remembers which chat and phone orders Facebook
// was told about. The database rules run in e2e/sql/fix-168.sql (one
// transaction, always rolled back). No browser, and nothing is ever sent
// to Facebook or Google: the sending itself is tested with made-up answers
// in src/lib/fix168.tracking.test.ts.

test('Facebook order table: runs twice, only the server can use it, deleting an order still works (one rolled-back transaction)', async () => {
  test.setTimeout(180_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  const migration = readFileSync('supabase/migration-101-fix168-meta-purchases.sql', 'utf8').replace(/^SELECT 'Fix 168 update done' AS result;$/m, '');
  const script = readFileSync('e2e/sql/fix-168.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(12);
});
