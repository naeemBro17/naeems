import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 158: units that go back into a lot (order cancelled, returned,
// deleted, a line removed in Edit order) fill other orders' "sold without
// stock" lines at once, oldest first, never the giving order's own lines,
// only while Inventory mode is On; the filler skips a line it cannot fill.
// The database rules run in e2e/sql/fix-158.sql (one transaction, always
// rolled back, made-up products only).

test('Give-back fills waiting "sold without stock" lines (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after it has been run.
  const migration = readFileSync('supabase/migration-097-fix158-give-back-fills-waiting.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
    .replace(/^SELECT 'Fix 158 update done' AS result;$/m, '');
  const script = readFileSync('e2e/sql/fix-158.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(25);
});
