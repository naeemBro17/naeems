// npm run verify   — build + unit tests (vitest) + browser tests (Playwright),
//                    printing ONE short summary line when everything passes,
//                    then (Fix 87) checks no test order is left on the live shop.
// (Batch 40: the old `verify:3`, three full runs in a row, was removed —
// each run downloads from the live Supabase project; see CLAUDE.md.)
// npm run verify:quick [-- e2e/x.spec.ts ...]
//                  — Batch 40: build + unit tests + only the browser test
//                    files this batch touched (changed on this branch or not
//                    yet committed), plus any named. Use it during a batch;
//                    run the full `verify` once at the end (CLAUDE.md).
//
// Batch 30 Part 1: full test logs are long, and reading them again and
// again used most of a session's budget. Everything is still run (nothing
// skipped or weakened); the full output goes to .verify/*.log and only
// failures are printed: the test, its error and file:line (the wording is
// in scripts/verifyReport.mjs). Browser tests run in two groups (see
// playwright.config.ts): "parallel" first, then "serial" (one at a time,
// alone). The HTML report is kept only when something failed.
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstLines, playwrightSummary, runOutput, shopReadsSummary, totalShopReads, vitestSummary } from './verifyReport.mjs';

const OUT = '.verify';
const runsArg = process.argv.find((a) => a.startsWith('--runs='));
const RUNS = runsArg ? Math.max(1, Number(runsArg.split('=')[1]) || 1) : 1;
const QUICK = process.argv.includes('--quick');

/** The browser test files this batch touched: changed since the branch
 *  left origin/main, or changed and not committed yet, plus any named. */
function touchedSpecs() {
  const git = (cmd) => {
    try {
      return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().split(/\r?\n/);
    } catch {
      return [];
    }
  };
  const named = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const changed = [
    ...git('git diff --name-only origin/main...HEAD'),
    ...git('git diff --name-only HEAD'),
    ...git('git ls-files --others --exclude-standard e2e'),
  ];
  const specs = [...named, ...changed].map((f) => f.trim().replace(/\\/g, '/')).filter((f) => /^e2e\/[^/]+\.spec\.ts$/.test(f));
  return [...new Set(specs)].filter((f) => existsSync(f)).sort();
}

function run(commandLine, logFile, env = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(commandLine, { shell: true, env: { ...process.env, ...env, FORCE_COLOR: '0' } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) => {
      writeFileSync(logFile, output);
      resolve({ code: code ?? 1, output, seconds: Math.round((Date.now() - started) / 1000) });
    });
  });
}

async function build() {
  const res = await run('npm run build', join(OUT, 'build.log'));
  if (res.code === 0) return { ok: true, line: `build OK (${res.seconds}s)` };
  const lines = res.output.split(/\r?\n/);
  const errors = lines.filter((l) => /error/i.test(l)).slice(0, 30);
  return { ok: false, line: `build FAILED (${res.seconds}s)\n${firstLines((errors.length ? errors : lines.slice(-30)).join('\n'), 30)}` };
}

async function vitest(round) {
  const jsonFile = join(OUT, `vitest-${round}.json`);
  rmSync(jsonFile, { force: true });
  const res = await run(`npx vitest run --reporter=json --outputFile=${jsonFile}`, join(OUT, `vitest-${round}.log`));
  if (!existsSync(jsonFile)) {
    return { ok: false, line: `vitest did not finish (${res.seconds}s)`, failures: [firstLines(res.output.split(/\r?\n/).slice(-30).join('\n'), 30)] };
  }
  return vitestSummary(JSON.parse(readFileSync(jsonFile, 'utf8')), res.seconds, res.code);
}

async function playwright(round, files = []) {
  const reports = [];
  const extraFailures = [];
  let seconds = 0;
  let exitOk = true;
  // Fix 73.1: how many shop reads went to live Supabase vs the tests' cache.
  const shopReads = { live: 0, cached: 0, files: 0 };
  for (const project of ['parallel', 'serial']) {
    const readsLog = join(OUT, `shop-reads-${project}-${round}.log`);
    rmSync(readsLog, { force: true });
    const jsonFile = join(OUT, `e2e-${project}-${round}.json`);
    const htmlDir = join(OUT, `e2e-${project}-${round}-html`);
    rmSync(jsonFile, { force: true });
    rmSync(htmlDir, { recursive: true, force: true });
    const only = files.length > 0 ? ` --pass-with-no-tests ${files.join(' ')}` : '';
    const res = await run(`npx playwright test --project=${project} --no-deps --reporter=dot,json,html${only}`, join(OUT, `e2e-${project}-${round}.log`), {
      PLAYWRIGHT_JSON_OUTPUT_NAME: jsonFile,
      PLAYWRIGHT_HTML_OUTPUT_DIR: htmlDir,
      PLAYWRIGHT_HTML_OPEN: 'never',
      E2E_SHOP_READS_LOG: readsLog,
    });
    seconds += res.seconds;
    if (existsSync(readsLog)) {
      const t = totalShopReads(readFileSync(readsLog, 'utf8'));
      shopReads.live += t.live;
      shopReads.cached += t.cached;
      shopReads.files += t.files;
    }
    if (!existsSync(jsonFile)) {
      exitOk = false;
      extraFailures.push(`  [${project}] Playwright did not finish\n${firstLines(res.output.split(/\r?\n/).slice(-20).join('\n'), 20)}`);
      continue;
    }
    const report = JSON.parse(readFileSync(jsonFile, 'utf8'));
    reports.push(report);
    // Fix 87: errors outside any test (e.g. the end-of-run clean-up in
    // e2e/global-teardown.ts could not delete test orders) fail the run too.
    for (const err of report.errors ?? []) {
      exitOk = false;
      extraFailures.push(`  [${project}] outside the tests (global set-up / clean-up)\n${firstLines(err.message ?? String(err), 12)}`);
    }
    const alone = playwrightSummary([report], null);
    if (res.code === 0 && alone.ok) rmSync(htmlDir, { recursive: true, force: true });
    else exitOk = exitOk && alone.ok;
  }
  const summary = playwrightSummary(reports, seconds);
  return { ...summary, line: summary.line + shopReadsSummary(shopReads), ok: summary.ok && exitOk, failures: [...summary.failures, ...extraFailures] };
}

mkdirSync(OUT, { recursive: true });
const started = Date.now();
const b = await build();
if (!b.ok) {
  console.log(b.line);
  process.exit(1);
}
let allOk = true;
if (QUICK) {
  const specs = touchedSpecs();
  const v = await vitest(1);
  if (specs.length === 0) {
    console.log(`${b.line} · ${v.line} · no browser test files touched`);
    if (!v.ok) console.log(v.failures.join('\n'));
    process.exit(v.ok ? 0 : 1);
  }
  console.log(`browser test files: ${specs.join(', ')}`);
  const e = await playwright(1, specs);
  console.log(runOutput('quick: ', b.line, v, e));
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  console.log(v.ok && e.ok ? `QUICK GREEN (${minutes} min) — run the full verify once at the end of the batch` : `FAILED (${minutes} min)`);
  process.exit(v.ok && e.ok ? 0 : 1);
}
for (let round = 1; round <= RUNS; round += 1) {
  const v = await vitest(round);
  const e = await playwright(round);
  console.log(runOutput(RUNS > 1 ? `run ${round}/${RUNS}: ` : '', b.line, v, e));
  allOk = allOk && v.ok && e.ok;
}
// Fix 87: the very last step: no test order may be left on the live shop
// (scripts/leftover-test-orders.ts; only here, never in verify:quick).
const leftover = await run('npx vite-node scripts/leftover-test-orders.ts', join(OUT, 'leftover-test-orders.log'));
console.log(leftover.output.trim() || `leftover test orders: the check printed nothing (exit ${leftover.code})`);
allOk = allOk && leftover.code === 0;
const minutes = ((Date.now() - started) / 60000).toFixed(1);
console.log(allOk ? `ALL GREEN (${minutes} min)` : `FAILED (${minutes} min)`);
process.exit(allOk ? 0 : 1);
