import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL } from './helpers/env';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 157 Part B: New order's customer search shows the name Naeem set
// (migration-096). Tested on the database in ONE transaction that is always
// rolled back; a second rolled-back read then checks that nothing stayed.

const MIGRATION = 'supabase/migration-096-fix157-customer-search-name.sql';
const UNDO = 'supabase/migration-096-fix157-customer-search-name-undo.sql';

test.skip(!E2E_ADMIN_EMAIL, 'Needs the admin test account in .env.e2e.');

/** A migration file without its BEGIN / COMMIT / closing SELECT. */
const body = (file: string) =>
  readFileSync(file, 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$[\s\S]*$/m, '');

/** The old search (the undo file's function) under the name e2e_f157_find_old. */
function oldAsE2e(): string {
  const text = body(UNDO);
  const start = text.indexOf('CREATE OR REPLACE FUNCTION admin_find_customers(');
  const end = text.indexOf('$$;', start) + 3;
  return text.slice(start, end).replace('FUNCTION admin_find_customers(', 'FUNCTION e2e_f157_find_old(');
}

type Check = { name: string; ok: boolean; detail: string };

test('database: search name = customer page name, renamed login and no-login, unchanged otherwise, phone search, undo (one rolled-back transaction)', async () => {
  test.setTimeout(300_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');

  const fnHash = `SELECT md5(pg_get_functiondef('admin_find_customers(text)'::regprocedure))`;
  const before = rowResult<{ hash: string }>(await runSql(`BEGIN;\nSELECT 'TEST_RESULT' AS tag, json_build_object('hash', (${fnHash}))::text AS results;\nROLLBACK;`));
  expect(before?.hash, 'the live search function was read').toBeTruthy();

  const script = readFileSync('e2e/sql/fix-157.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{OLD_AS_E2E}}', () => oldAsE2e())
    .replaceAll('{{MIGRATION}}', () => body(MIGRATION))
    .replaceAll('{{UNDO}}', () => body(UNDO));
  const output = await runSql(`BEGIN;\n${script}`);
  const results = rowResult<Check[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBe(9);
  for (const r of results ?? []) if (!r.name.startsWith('07')) console.log(`${r.name}: ${r.detail}`);

  // Nothing stayed behind: the live search, the copy, the made-up names.
  const picked = JSON.parse((results ?? []).find((r) => r.name.startsWith('07'))?.detail || '{}') as Record<string, string>;
  const login = (picked.login ?? '').replace(/^p:/, '');
  const noLogin = picked.nologin ?? '';
  const after = rowResult<{ hash: string; copy: boolean; profile: boolean; customer: boolean }>(
    await runSql(`BEGIN;
SELECT 'TEST_RESULT' AS tag, json_build_object(
  'hash', (${fnHash}),
  'copy', to_regprocedure('public.e2e_f157_find_old(text)') IS NOT NULL,
  'profile', EXISTS (SELECT 1 FROM profiles WHERE full_name = 'Zzoni Testname' OR id::text = '${login.replace(/'/g, "''")}' AND full_name = 'Zzoni Testname'),
  'customer', EXISTS (SELECT 1 FROM customers WHERE full_name = 'Zzana Testlocked' OR customer_key = '${noLogin.replace(/'/g, "''")}' AND name_locked AND full_name = 'Zzana Testlocked')
)::text AS results;
ROLLBACK;`)
  );
  expect(after, 'the after-check ran').not.toBeNull();
  expect(after?.hash, 'the live search function is as it was').toBe(before?.hash);
  expect(after?.copy, 'the test copy of the old search is gone').toBe(false);
  expect(after?.profile, 'no profile kept the made-up name').toBe(false);
  expect(after?.customer, 'no customer kept the made-up name').toBe(false);
});
