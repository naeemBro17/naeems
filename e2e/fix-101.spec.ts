import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { STORAGE_FILE } from './helpers/storageGuard';
import { waitForViewTransitionsToFinish } from './helpers/animations';

/**
 * Fix 101 Part 1: a reload of /shop in a tab that was used before must load
 * like a first visit (a few photos near the top, page at the top), not like
 * a Back (every card's photo at once). Photos are counted through the
 * Storage placeholder route (e2e/fixtures.ts), so nothing real is downloaded.
 */

/** Frame captures for reports/fix-101.txt. */
const SHOTS = 'reports/fix-101-screens';

/** How long a reload is watched for photo requests after the cards show. */
const SETTLE_MS = 2500;

async function scrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

async function scrollBy(page: Page, dy: number): Promise<void> {
  await page.evaluate((delta) => window.scrollBy({ top: delta, behavior: 'instant' }), dy);
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolve) => {
        const y = window.scrollY;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY === y)));
      })
  );
}

/** Records how many cards the grid drew the first time any card appeared
 *  (a fresh visit draws a few and adds the rest in steps; only a real Back
 *  draws them all at once). */
async function watchFirstDraw(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __firstDraw: number | null };
    w.__firstDraw = null;
    const observer = new MutationObserver(() => {
      if (w.__firstDraw !== null) return;
      const n = document.querySelectorAll('.product-card').length;
      if (n > 0) w.__firstDraw = n;
    });
    document.addEventListener('DOMContentLoaded', () =>
      observer.observe(document.body, { childList: true, subtree: true })
    );
  });
}

async function firstDraw(page: Page): Promise<number | null> {
  return page.evaluate(() => (window as unknown as { __firstDraw: number | null }).__firstDraw);
}

/** Counts the Storage photo reads made while `action` runs and the page settles. */
async function countPhotos(page: Page, action: () => Promise<void>): Promise<number> {
  const seen = new Set<string>();
  const onRequest = (request: { url: () => string }) => {
    const url = request.url();
    if (STORAGE_FILE.test(url)) seen.add(url);
  };
  page.on('request', onRequest);
  try {
    await action();
    await page.waitForSelector('.product-card');
    await page.waitForTimeout(SETTLE_MS);
  } finally {
    page.off('request', onRequest);
  }
  return seen.size;
}

test.describe('Fix 101 Part 1 — a reload of /shop is a first visit, not a Back', () => {
  test('Back still restores the spot; two reloads load few photos and start at the top', async ({ page }) => {
    await watchFirstDraw(page);
    const firstVisit = await countPhotos(page, async () => {
      await page.goto('/shop');
    });

    // A real Back: the spot comes back and every card is drawn at once (as before).
    await scrollBy(page, 700);
    const before = await scrollY(page);
    expect(before).toBeGreaterThan(300);
    const viewportHeight = page.viewportSize()?.height ?? 800;
    const cards = page.locator('.product-card');
    let target = cards.first();
    for (let i = 0; i < (await cards.count()); i++) {
      const box = await cards.nth(i).boundingBox();
      if (box && box.y >= 60 && box.y + box.height <= viewportHeight) {
        target = cards.nth(i);
        break;
      }
    }
    await target.click();
    await expect(page).toHaveURL(/\/product\//);
    await waitForViewTransitionsToFinish(page);
    await page.goBack();
    await expect(page).toHaveURL('/shop');
    await waitForViewTransitionsToFinish(page);
    expect(Math.abs((await scrollY(page)) - before)).toBeLessThan(5);
    await page.screenshot({ path: `${SHOTS}/reload-0-back-spot-restored.png` });
    const total = await page.evaluate(() => document.querySelectorAll('.product-card').length);
    expect(total).toBeGreaterThan(20);

    // Two reloads in the same tab (its scroll memory in sessionStorage is full).
    for (let round = 1; round <= 2; round++) {
      const photos = await countPhotos(page, async () => {
        await page.reload();
      });
      test.info().annotations.push({
        type: `reload ${round}`,
        description: `${photos} photos (first visit ${firstVisit}, cards on the page ${total})`,
      });
      expect(await scrollY(page)).toBe(0);
      await page.screenshot({ path: `${SHOTS}/reload-${round}-starts-at-top.png` });
      // The grid's first frame on a reload is a first visit's few cards.
      expect(await firstDraw(page)).toBeLessThanOrEqual(8);
      // Like a first visit: a handful near the top, nowhere near every card.
      expect(photos).toBeLessThanOrEqual(Math.max(firstVisit + 6, 24));
    }
  });
});
