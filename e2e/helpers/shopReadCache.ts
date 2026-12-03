import { appendFileSync } from 'node:fs';
import { test, type BrowserContext, type Page, type Route } from '@playwright/test';
import {
  ShopReadStore,
  cacheSwitchedOff,
  changesShopData,
  isCacheableAnswer,
  isShopRead,
  keptHeaders,
  shopReadKey,
  shopReadsLine,
} from './shopReadRules';

/**
 * Fix 73.1: tests stop downloading the same live shop data again and again.
 *
 * Supabase's Free plan allows 5 GB of egress a month, and our own test runs
 * used most of it: every page open in every test read the whole product
 * list (~130 KB) from the LIVE database again (reports/egress-check.txt).
 *
 * Every browser context in the suite (e2e/fixtures.ts) now answers the
 * shop-wide reads (products_view, product_variants_view, categories, brands,
 * app_settings — rules in ./shopReadRules.ts) from memory once the same read
 * was made before IN THE SAME TEST FILE:
 *   - the first ask goes to Supabase and its answer (200 only) is kept;
 *   - later asks with the same address and the same sign-in are answered
 *     from memory, with the same body and headers;
 *   - everything is forgotten when the test file changes, and whenever any
 *     context writes to the database or signs in / out (any non-GET to
 *     /rest/v1/ or /auth/v1/), and whenever a test helper changes data
 *     outside the browser (e2e/helpers/api.ts writes, runSql).
 * A test's own page.route / context.route always runs first (Playwright
 * runs the newest route first, and this one is added when the context is
 * made), so a test that fakes or watches these reads still does.
 *
 * Off for a whole run: E2E_LIVE_SHOP_READS=1. Off for one test whose point
 * is reading the shop data from the live database: useLiveShopReads(page).
 *
 * At the end of each test file one line is printed:
 * "Supabase shop reads: N from live, M from cache" (npm run verify adds
 * them up; E2E_SHOP_READS_LOG names the file it collects them in).
 */

interface Kept {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

const OFF = cacheSwitchedOff(process.env);

let store = new ShopReadStore<Kept>();
let storeFile: string | null = null;

const installed = new WeakSet<BrowserContext>();
const liveContexts = new WeakSet<BrowserContext>();

/** The test file running now in this worker (null between tests). */
function currentFile(): string | null {
  try {
    return test.info().file;
  } catch {
    return null;
  }
}

function report(file: string, live: number, cached: number): void {
  if (live + cached === 0) return;
  const line = shopReadsLine(live, cached);
  console.log(`${line}  (${file.replace(/\\/g, '/').split('/').pop()})`);
  const log = process.env.E2E_SHOP_READS_LOG;
  if (log) {
    try {
      appendFileSync(log, `${line}\n`);
    } catch {
      // The summary only misses this file's count.
    }
  }
}

/** A new test file starts: the previous file's cache is reported and dropped. */
export function startShopReadsFile(file: string): void {
  if (storeFile === file) return;
  finishShopReadsFile();
  storeFile = file;
}

/** The worker ends (or the file changed): report and drop the cache. */
export function finishShopReadsFile(): void {
  if (storeFile !== null) report(storeFile, store.live, store.cached);
  storeFile = null;
  store = new ShopReadStore<Kept>();
}

/** Something may have changed the shop data: forget every kept answer. */
export function shopDataChanged(): void {
  store.clear();
}

/** This test's counts so far in the current file (e2e/fix-73-1.spec.ts). */
export function shopReadCounts(): { live: number; cached: number; kept: number } {
  return { live: store.live, cached: store.cached, kept: store.size };
}

/**
 * Opt-out for a test whose point is to read the shop data from the live
 * database (e.g. it changes a product by a path the cache cannot see and
 * then expects the page to show it): every shop read of this page's
 * context goes to Supabase.
 */
export function useLiveShopReads(target: Page | BrowserContext): void {
  const context = 'context' in target ? target.context() : target;
  liveContexts.add(context);
}

function fulfill(route: Route, kept: Kept): Promise<void> {
  return route.fulfill({ status: kept.status, headers: kept.headers, body: kept.body });
}

/** Adds the read-through cache to a context. Safe to call twice. */
export async function cacheShopReads(context: BrowserContext): Promise<void> {
  if (OFF || installed.has(context)) return;
  installed.add(context);

  // Every request is seen here, also the ones a test's own route answers
  // or sends on itself, so no write slips past the cache.
  context.on('request', (request) => {
    if (changesShopData(request.method(), request.url())) shopDataChanged();
  });

  await context.route(
    (url) => isShopRead('GET', url.toString()),
    async (route) => {
      const request = route.request();
      const file = currentFile();
      if (liveContexts.has(context) || file === null || !isShopRead(request.method(), request.url())) return route.fallback();
      startShopReadsFile(file);
      const target = store;
      const key = shopReadKey(request.url(), await request.allHeaders());
      const kept = target.get(key);
      if (kept) {
        target.cached += 1;
        return fulfill(route, kept);
      }
      const startedAt = target.begin();
      let answer: Kept;
      try {
        const response = await route.fetch();
        answer = { status: response.status(), headers: keptHeaders(response.headers()), body: await response.body() };
      } catch {
        // Supabase could not be reached (or the page went away): the page
        // sees a failed request, as it would without this cache.
        return route.abort('failed').catch(() => undefined);
      }
      target.live += 1;
      if (isCacheableAnswer(answer.status)) target.put(key, answer, startedAt);
      return fulfill(route, answer).catch(() => undefined);
    }
  );
}
