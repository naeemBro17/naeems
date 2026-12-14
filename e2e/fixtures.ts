import { test as base, type Browser, type BrowserContext } from '@playwright/test';
import { blockAdTracking, blockAdTrackingInContext } from './helpers/tracking';
import { mockSteadfastByDefault } from './helpers/steadfastMock';
import { guardStorage, storageLeakCount, storageLeaksSince } from './helpers/storageGuard';
import { cacheShopReads, finishShopReadsFile, startShopReadsFile } from './helpers/shopReadCache';

/**
 * Every test in this suite goes through this fixture, not raw `@playwright/
 * test` — ad-tracking network calls are blocked unconditionally, for every
 * test, so a future spec file can't forget to do it and leak a fake
 * conversion into Naeem's real Facebook Pixel / Google Analytics data
 * (reports/batch-21.txt Part 3).
 *
 * Batch 30: the same for Steadfast. Every page in every test (including
 * extra pages a test opens in the same context) gets a mocked steadfast
 * function, so a test can never reach the real Steadfast API or book a real
 * parcel. A test that needs a particular answer adds its own page.route,
 * which takes precedence (e2e/helpers/steadfastMock.ts).
 *
 * Batch 40: the same for Supabase Storage files (e2e/helpers/storageGuard.ts)
 * — pictures and videos are answered locally with tiny placeholders, in
 * every context, including the ones a test opens itself with
 * browser.newContext() / browser.newPage(). A test that still downloads a
 * real Storage file fails.
 *
 * Fix 73.1: the shop-wide database reads (products, options, categories,
 * brands, settings) are read from live Supabase once per test file and then
 * answered from memory, until anything writes or signs in
 * (e2e/helpers/shopReadCache.ts). E2E_LIVE_SHOP_READS=1 turns it off.
 *
 * Fix 92: a live campaign's pop-up (WinterPopup) opens 1.5 s after a Home or
 * Shop page loads and covers the page. Every test starts as a customer who
 * already closed it: the shop's own "closed" memory
 * (localStorage naeems.winterPopSeen.<campaign id> = '1') reads as set for
 * every campaign. A test ABOUT the pop-up opts back in with
 * test.use({ campaignPopup: 'show' }), or showCampaignPopup(context) for a
 * context it opens itself; closing it then saves the real value as before.
 */

/** Fix 92: the shop's localStorage key for "this campaign's pop-up was closed" (src/components/campaign/WinterPopup.tsx). */
export const CAMPAIGN_POPUP_SEEN_PREFIX = 'naeems.winterPopSeen.';
/** sessionStorage flag: this visit shows the campaign pop-up as a first-time visitor would. */
const CAMPAIGN_POPUP_SHOW_FLAG = 'e2e.campaignPopup.show';

/** Fix 92: this context's pages show the campaign pop-up (for tests about it). */
export async function showCampaignPopup(context: BrowserContext): Promise<void> {
  await context.addInitScript((flag) => {
    try {
      window.sessionStorage.setItem(flag, '1');
    } catch {
      // No storage in this page (about:blank): nothing to set.
    }
  }, CAMPAIGN_POPUP_SHOW_FLAG);
}

/** Everything every browser context in the suite gets. */
async function prepareContext(context: BrowserContext): Promise<void> {
  await guardStorage(context);
  await cacheShopReads(context);
  await blockAdTrackingInContext(context);
  await mockSteadfastByDefault(context);
  // Batch 70: the side cart opens by itself on the first add of a visit.
  // Older specs add to the cart and keep tapping the page, so for them the
  // visit starts as "panel already shown" (later adds fly into the bubble).
  // e2e/batch-70.spec.ts marks its visits fresh to test the first add.
  await context.addInitScript(() => {
    try {
      if (!window.sessionStorage.getItem('e2e.b70.fresh')) window.sessionStorage.setItem('naeems.sideCartShown', '1');
    } catch {
      // No storage in this page (about:blank): nothing to set.
    }
  });
  // Fix 92: the campaign pop-up counts as already closed (see the top of
  // this file). Only a key that was never saved reads as '1'; a real save
  // (the pop-up's own close) is read back unchanged.
  await context.addInitScript(
    ([prefix, flag]) => {
      try {
        const store = window.localStorage;
        const realGet = Storage.prototype.getItem;
        Storage.prototype.getItem = function getItem(this: Storage, key: string): string | null {
          const value = realGet.call(this, key);
          if (value !== null || this !== store || !key.startsWith(prefix)) return value;
          return realGet.call(window.sessionStorage, flag) === '1' ? null : '1';
        };
      } catch {
        // No storage in this page (about:blank): nothing to set.
      }
    },
    [CAMPAIGN_POPUP_SEEN_PREFIX, CAMPAIGN_POPUP_SHOW_FLAG] as const
  );
}

const prepared = new WeakSet<BrowserContext>();

/** Contexts a test makes itself get the same protections. */
function protectNewContexts(browser: Browser): void {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args: Parameters<Browser['newContext']>) => {
    const context = await newContext(...args);
    if (!prepared.has(context)) {
      prepared.add(context);
      await prepareContext(context);
    }
    return context;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args: Parameters<Browser['newPage']>) => {
    const page = await newPage(...args);
    const context = page.context();
    if (!prepared.has(context)) {
      prepared.add(context);
      await prepareContext(context);
    }
    return page;
  };
}

export const test = base.extend<{ shopReadsFile: void; campaignPopup: 'seen' | 'show' }, { protectedBrowser: void }>({
  // Fix 92: 'seen' (default) = the campaign pop-up was already closed;
  // 'show' = a first visit, for tests about the pop-up itself.
  campaignPopup: ['seen', { option: true }],
  protectedBrowser: [
    async ({ browser }, use) => {
      protectNewContexts(browser);
      await use();
      // The last test file of this worker prints its shop-read count.
      finishShopReadsFile();
    },
    { scope: 'worker', auto: true },
  ],
  // One shop-read cache per test file (a new file starts empty).
  shopReadsFile: [
    async ({}, use, testInfo) => {
      startShopReadsFile(testInfo.file);
      await use();
    },
    { auto: true },
  ],
  context: async ({ context, campaignPopup }, use) => {
    if (!prepared.has(context)) {
      prepared.add(context);
      await prepareContext(context);
    }
    if (campaignPopup === 'show') await showCampaignPopup(context);
    const leaksBefore = storageLeakCount();
    await use(context);
    const leaked = storageLeaksSince(leaksBefore);
    if (leaked.length > 0) {
      throw new Error(
        `This test downloaded ${leaked.length} real file(s) from Supabase Storage (Batch 40: tests must not). ` +
          `First: ${leaked[0]}. Use route.fallback() (not route.continue()) in a page.route for Storage.`
      );
    }
  },
  page: async ({ page }, use) => {
    await blockAdTracking(page);
    await use(page);
  },
});

export { expect } from '@playwright/test';
