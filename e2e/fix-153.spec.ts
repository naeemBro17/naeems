import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 153: the database part, in e2e/sql/fix-153.sql: future-dated money
// entries are still refused everywhere (Part A was stopped), and the new
// lot_pdf_aliases table is staff only. One transaction that is always
// rolled back (migration-093 in front of it). Nothing is saved on the live
// shop. The screens are in e2e/fix-153-screens.spec.ts (every write mocked).

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');

test('database: future dates still refused, invoice matches staff only (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  const migration = readFileSync('supabase/migration-093-fix153-imports.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
    .replace(/^SELECT to_regclass\('public\.lot_pdf_aliases'\) AS table_created;$/m, '');
  const script = readFileSync('e2e/sql/fix-153.sql', 'utf8').replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  for (const r of results ?? []) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` → ${r.detail}`}`);
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(20);
});
