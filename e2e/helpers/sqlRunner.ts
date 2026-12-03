import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shopDataChanged } from './shopReadCache';

/**
 * Batch 39: runs a SQL script on the linked Supabase project with the
 * Supabase command line (supabase/.temp is linked to the live project on
 * this computer). Used only for scripts that are safe on the live
 * database: e2e/sql/batch-39-inventory.sql ends with an error, so every
 * change it makes is undone; e2e/sql/batch-39-lock.sql works only on its
 * own hidden throwaway rows and removes them.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The supabase command: $SUPABASE_CLI, else the copy npx keeps in its cache
 *  (Windows: AppData\Local\npm-cache\_npx; Mac / Linux: ~/.npm/_npx). */
export function supabaseCli(): string | null {
  if (process.env.SUPABASE_CLI && existsSync(process.env.SUPABASE_CLI)) return process.env.SUPABASE_CLI;
  const name = process.platform === 'win32' ? 'supabase.cmd' : 'supabase';
  const local = join(root, 'node_modules', '.bin', name);
  if (existsSync(local)) return local;
  for (const cache of [join(homedir(), 'AppData', 'Local', 'npm-cache', '_npx'), join(homedir(), '.npm', '_npx')]) {
    if (!existsSync(cache)) continue;
    for (const dir of readdirSync(cache)) {
      const bin = join(cache, dir, 'node_modules', '.bin', name);
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

/**
 * Batch 63: the command line signs in with a temporary login role
 * (cli_login_postgres) and gives it a NEW password on every run. Two runs at
 * the same moment (two test workers) change each other's password, and one
 * of them fails with "password authentication failed for user
 * cli_login_postgres" or stops after "Initialising login role...". So only
 * one run signs in at a time on this computer (a lock folder every test
 * worker shares, held for the first seconds of a run: scripts themselves
 * may still overlap, which batch-39's two-orders test needs), and a run
 * that still could not sign in is tried again.
 */
const LOCK_DIR = join(tmpdir(), 'naeems-supabase-sql.lock');
/** A lock older than this was left by a test run that was stopped. */
const STALE_LOCK_MS = 60_000;
const SIGN_IN_TRIES = 3;
/** How long a run keeps others from signing in (or until it ends). */
const SIGN_IN_MS = 4000;

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function takeLock(): Promise<void> {
  for (;;) {
    try {
      mkdirSync(LOCK_DIR);
      return;
    } catch {
      try {
        if (Date.now() - statSync(LOCK_DIR).mtimeMs > STALE_LOCK_MS) rmSync(LOCK_DIR, { recursive: true, force: true });
      } catch {
        // The lock was just released: try again.
      }
      await wait(250);
    }
  }
}

function releaseLock(): void {
  rmSync(LOCK_DIR, { recursive: true, force: true });
}

async function runOnce(cli: string, file: string): Promise<string> {
  await takeLock();
  return new Promise((resolvePromise) => {
    let out = '';
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      releaseLock();
    };
    const timer = setTimeout(release, SIGN_IN_MS);
    // Batch 43: Supabase CLI 3 refuses SQL on the hosted project from an
    // agent run unless it is confirmed. Naeem allowed --yes for these test
    // scripts (they always end in ROLLBACK) on 11 Nov 2026.
    const child = spawn(`"${cli}"`, ['db', 'query', '--linked', '--yes', '-f', `"${file}"`], { cwd: root, shell: true });
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('close', () => {
      release();
      resolvePromise(out);
    });
  });
}

/** The run never signed in (no answer from the database at all). */
function couldNotSignIn(output: string): boolean {
  return /password authentication failed|failed to connect as temp role/.test(output) || !output.includes('{');
}

/** Runs the SQL; resolves with everything the command printed. */
export async function runSql(sql: string): Promise<string> {
  const cli = supabaseCli();
  if (!cli) throw new Error('The Supabase command line was not found (set SUPABASE_CLI).');
  const dir = mkdtempSync(join(tmpdir(), 'b39-sql-'));
  const file = join(dir, 'script.sql');
  writeFileSync(file, sql);
  let out = '';
  for (let attempt = 1; attempt <= SIGN_IN_TRIES; attempt += 1) {
    out = await runOnce(cli, file);
    if (!couldNotSignIn(out)) break;
    await wait(2000);
  }
  // Fix 73.1: the script may have changed shop data: the tests' shop-read
  // cache forgets what it kept.
  shopDataChanged();
  return out;
}

/** The error message the database returned, or null when the script ran
 *  without one. */
export function sqlError(output: string): string | null {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const outer = JSON.parse(output.slice(start, end + 1)) as { _tag?: string; error?: { message?: string } };
    if (outer._tag !== 'Error' && !outer.error) return null;
    const message = outer.error?.message ?? '';
    const brace = message.indexOf('{');
    if (brace < 0) return message;
    const inner = JSON.parse(message.slice(brace)) as { message?: string };
    return inner.message ?? message;
  } catch {
    return null;
  }
}

/** The JSON a script hands back with RAISE EXCEPTION 'TEST_RESULT:<json>'. */
export function testResult<T>(output: string): T | null {
  const message = sqlError(output);
  if (!message) return null;
  const match = /TEST_RESULT:([[{][\s\S]*[\]}])\s*\nCONTEXT/.exec(message);
  if (!match) return null;
  try {
    return JSON.parse(match[1]) as T;
  } catch {
    return null;
  }
}

/** Batch 41: a script that ends with
 *    SELECT 'TEST_RESULT' AS tag, <json>::text AS results … ; ROLLBACK;
 *  hands its results back as a row (long error messages are cut short by
 *  the command line). */
export function rowResult<T>(output: string): T | null {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const body = JSON.parse(output.slice(start, end + 1)) as { rows?: { tag?: string; results?: string }[] };
    const row = body.rows?.find((r) => r.tag === 'TEST_RESULT');
    return row?.results ? (JSON.parse(row.results) as T) : null;
  } catch {
    return null;
  }
}

/** Splits a script into its "-- @step name" parts, with {{KEY}} filled in. */
export function sqlSteps(text: string, values: Record<string, string>): Record<string, string> {
  const steps: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const step = /^-- @step (\w+)/.exec(line);
    if (step) {
      current = step[1];
      steps[current] = [];
      continue;
    }
    if (current) steps[current].push(line);
  }
  const fill = (s: string) => Object.entries(values).reduce((acc, [k, v]) => acc.replaceAll(`{{${k}}}`, v), s);
  return Object.fromEntries(Object.entries(steps).map(([k, lines]) => [k, fill(lines.join('\n'))]));
}
