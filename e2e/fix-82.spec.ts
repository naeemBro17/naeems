import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';
import { E2E_ADMIN_EMAIL } from './helpers/env';

// Fix 82: a new product or size never had its stock checked against its
// lots while Inventory mode is On.
//
// The database part (e2e/sql/fix-82.sql) is one transaction that is always
// rolled back, with made-up products only. Inventory mode is changed only
// inside that transaction (test mode); the live shop is never touched.
// No screen changed, so there is no browser part.

type Check = { name: string; ok: boolean; detail: string };

const script = (): string =>
  readFileSync('e2e/sql/fix-82.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);

const migration = (): string =>
  readFileSync('supabase/migration-082-fix82-stock-status-sync.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');

async function run(sql: string): Promise<Check[]> {
  const output = await runSql(sql);
  const results = rowResult<Check[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  return results ?? [];
}

function failures(results: Check[]): string[] {
  return results.filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
}

test('database: new products and sizes get their stock from lots (one rolled-back transaction each)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');

  // The live database as it is: while it does not have migration-082 the
  // "[before]" checks run (the bug must still show); once Naeem has run it,
  // the "[after]" checks run here too.
  const before = await run(`BEGIN;\n${script()}`);
  expect(failures(before)).toEqual([]);
  expect(before.length).toBeGreaterThanOrEqual(15);

  // After the fix: the migration runs first in the same transaction (safe to
  // run more than once).
  const after = await run(`BEGIN;\n${migration()}\n${script()}`);
  expect(after.find((r) => r.name === 'Phase')?.detail ?? '').toMatch(/^after/);
  expect(failures(after)).toEqual([]);
  expect(after.length).toBeGreaterThanOrEqual(15);
});
