import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

// Fix 159: Back mirrors forward. A Back from a product page (the in-app <-
// and the phone's Back) runs with vt-back next to vt-hero, so the page
// around the image plays the forward open in reverse; the forward open has
// no vt-back. A phone Back to any other page crossfades (vt-fade) like the
// in-app <- instead of switching instantly. The bottom sheet's close takes
// as long as its opening and the sheet stays on the page until it ends.

/** Records <html>'s classes at the moment each View Transition updates the page. */
async function recordTransitionClasses(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __vtClasses: string[] };
    w.__vtClasses = [];
    const original = document.startViewTransition?.bind(document);
    if (!original) return;
    document.startViewTransition = ((update: () => unknown) =>
      original(() => {
        w.__vtClasses.push(document.documentElement.className);
        return update();
      })) as typeof document.startViewTransition;
  });
}

async function transitionClasses(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __vtClasses: string[] }).__vtClasses);
}

async function transitionsFinished(page: Page): Promise<void> {
  await page.waitForFunction(() => !/\bvt-/.test(document.documentElement.className));
}

test('Back from a product page plays the reverse variant, forward does not', async ({ page }) => {
  await recordTransitionClasses(page);
  await page.goto('/shop');
  await page.waitForSelector('.product-card');
  await page.locator('.product-card').first().click();
  await expect(page).toHaveURL(/\/product\//);
  await transitionsFinished(page);
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page).toHaveURL('/shop');
  await transitionsFinished(page);
  await page.locator('.product-card').first().click();
  await expect(page).toHaveURL(/\/product\//);
  await transitionsFinished(page);
  await page.goBack();
  await expect(page).toHaveURL('/shop');
  await transitionsFinished(page);

  const classes = (await transitionClasses(page)).map((c) => c.split(/\s+/).filter((x) => x.startsWith('vt-')).sort().join(' '));
  expect(classes).toEqual(['vt-hero', 'vt-back vt-hero', 'vt-hero', 'vt-back vt-hero']);
});

test('Phone Back to a non-product page crossfades like the in-app <-', async ({ page }) => {
  await recordTransitionClasses(page);
  await page.goto('/brands');
  const brand = page.locator('.brands-grid__item a, .brands-grid__item button').first();
  await brand.click();
  await expect(page).toHaveURL(/\/brand\//);
  await transitionsFinished(page);
  await page.goBack();
  await expect(page).toHaveURL('/brands');
  await transitionsFinished(page);

  const classes = (await transitionClasses(page)).map((c) => c.split(/\s+/).filter((x) => x.startsWith('vt-')).join(' '));
  expect(classes).toEqual(['vt-fade', 'vt-fade']);
});

test('Bottom sheet closes in the same time it opens and is removed only after', async ({ page }) => {
  await recordTransitionClasses(page);
  await page.goto('/shop');
  await page.waitForSelector('.product-card');
  await page.getByRole('button', { name: /Filter products/ }).click();
  await expect(page.locator('.sheet-panel')).toBeVisible();
  const openMs = await page.locator('.sheet-panel').evaluate((el) => Number.parseFloat(getComputedStyle(el).animationDuration) * 1000);
  await page.waitForTimeout(500);

  const result = await page.evaluate(async () => {
    const start = performance.now();
    document.querySelector<HTMLButtonElement>('.sheet-panel .sheet-close')?.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const panel = document.querySelector('.sheet-panel--closing');
    const closeMs = panel ? Number.parseFloat(getComputedStyle(panel).animationDuration) * 1000 : 0;
    const backdrop = document.querySelector('.sheet-backdrop--closing');
    const backdropMs = backdrop ? Number.parseFloat(getComputedStyle(backdrop).animationDuration) * 1000 : 0;
    await new Promise((r) => setTimeout(r, 200));
    const stillThereAt200 = document.querySelector('.sheet-panel') !== null;
    await new Promise<void>((r) => {
      const tick = () => (document.querySelector('.sheet-panel') ? requestAnimationFrame(tick) : r());
      tick();
    });
    return { closeMs, backdropMs, stillThereAt200, removedAfter: performance.now() - start };
  });

  expect(openMs).toBe(280);
  expect(result.closeMs).toBe(openMs);
  expect(result.backdropMs).toBe(openMs);
  expect(result.stillThereAt200).toBe(true);
  expect(result.removedAfter).toBeGreaterThanOrEqual(270);
  // Closing a sheet is a same-page Back: it never starts a page crossfade.
  expect(await transitionClasses(page)).toEqual([]);
});
