import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 161: the "COD via Steadfast" payment line (the money Steadfast
// collected) keeps its method; its amount and date can still be changed,
// and every other payment line works as before. Delivery and the payout
// "COD differs" correction run through their real functions. The database
// rules run in e2e/sql/fix-161.sql (one transaction, always rolled back,
// made-up rows only).

test('The Steadfast COD line keeps its method (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after it has been run.
  const migration = readFileSync('supabase/migration-098-fix161-cod-line-lock.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
    .replace(/^SELECT 'Fix 161 update done' AS result;$/im, '');
  const script = readFileSync('e2e/sql/fix-161.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(24);
});
