import { mkdirSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Fix 149 Part B: the admin's picture / video upload boxes. On a computer a
// file can be dropped on the box or the box clicked; on a phone the whole
// box is one tap area. Nothing is uploaded and nothing is saved here: the
// file chooser is only opened (Playwright catches it), never given a file.

const SHOTS = 'reports/fix-149-frames/dropzones';

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block' });

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

async function opensChooser(page: Page, target: Locator): Promise<boolean> {
  const chooser = page.waitForEvent('filechooser', { timeout: 4000 }).then(() => true).catch(() => false);
  await target.click();
  return chooser;
}

/** The phone shows "Tap to upload", a computer the drag line (the other is hidden). */
async function expectHint(box: Locator, touch: boolean): Promise<void> {
  await expect(box.locator(touch ? '.file-drop__tap' : '.file-drop__click').first()).toBeVisible();
  await expect(box.locator(touch ? '.file-drop__click' : '.file-drop__tap').first()).toBeHidden();
}

/** What the screen shows with `target` scrolled into view. */
async function shot(page: Page, name: string, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' });
}

async function openBrands(page: Page): Promise<void> {
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=brands');
  await expect(page.locator('.adm-page-header__title')).toHaveText('Brands', { timeout: 30_000 });
}

for (const device of [
  { name: 'computer', width: 1280, height: 900, touch: false, hint: 'Drag a file here, or click to choose' },
  { name: 'phone', width: 390, height: 844, touch: true, hint: 'Tap to upload' },
] as const) {
  test.describe(device.name, () => {
    test.use({ viewport: { width: device.width, height: device.height }, hasTouch: device.touch, isMobile: device.touch });

    test(`${device.width} px: brand boxes (empty and filled), product and category boxes; the box and the buttons open the chooser; "${device.hint}"`, async ({ page }) => {
      test.setTimeout(150_000);

      // ---- New brand: every box empty.
      await openBrands(page);
      await page.locator('.adm-page-header').getByRole('button', { name: 'Add brand' }).click();
      const boxes = page.locator('form.adm-brand-form .file-drop');
      await expect(boxes.first()).toBeVisible({ timeout: 15_000 });
      expect(await boxes.count()).toBeGreaterThanOrEqual(4);
      await expectHint(boxes.first(), device.touch);
      await expect(boxes.first()).toContainText('Add logo');
      expect(await opensChooser(page, boxes.first().locator('.adm-media-field__box')), 'a tap / click on the box opens the chooser').toBe(true);
      expect(await opensChooser(page, page.locator('.adm-media-field__actions').first().getByRole('button', { name: 'Upload' })), 'the Upload button still opens it').toBe(true);

      if (device.touch) {
        // A finger resting on a box still scrolls the page. Fix 166: the new
        // brand window fits on a tall phone, so the check uses a short screen.
        await page.setViewportSize({ width: device.width, height: 560 });
        await page.evaluate(() => window.scrollTo(0, 0));
        const cdp = await page.context().newCDPSession(page);
        const box = await boxes.nth(1).boundingBox();
        expect(box).not.toBeNull();
        const x = (box?.x ?? 0) + 40;
        const y = Math.min((box?.y ?? 0) + 30, 560 - 60);
        const before = await page.evaluate(() => {
          const start = document.querySelectorAll('form.adm-brand-form .file-drop')[1];
          let el = start?.parentElement ?? null;
          while (el && !(el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
          return (el ?? (document.scrollingElement as HTMLElement)).scrollTop;
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 12; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - (220 * i) / 12 }] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(500);
        const after = await page.evaluate(() => {
          const start = document.querySelectorAll('form.adm-brand-form .file-drop')[1];
          let el = start?.parentElement ?? null;
          while (el && !(el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
          return (el ?? (document.scrollingElement as HTMLElement)).scrollTop;
        });
        expect(after, 'the page scrolls with a finger on an upload box').toBeGreaterThan(before);
        await page.setViewportSize({ width: device.width, height: device.height });
      }

      await shot(page, `brand-empty-${device.width}`, boxes.first());
      await shot(page, `brand-empty-lower-${device.width}`, boxes.nth(3));

      // ---- An existing brand with a logo: filled boxes; Replace and Remove still work.
      await openBrands(page);
      const withLogo = page.locator('[data-testid="brand-row-admin"]', { has: page.locator('img') }).first();
      await withLogo.locator('.adm-lrow__open').click();
      const logoImg = page.getByTestId('brand-logo-img');
      await expect(logoImg).toBeVisible({ timeout: 15_000 });
      // The first field is the Logo.
      const logoField = page.locator('form.adm-brand-form .adm-media-field').first();
      expect(await opensChooser(page, logoField.getByRole('button', { name: 'Replace' })), 'Replace opens the chooser').toBe(true);
      await shot(page, `brand-filled-${device.width}`, logoImg);
      await logoField.getByRole('button', { name: 'Remove' }).click();
      await expect(logoImg).toHaveCount(0);
      await expect(logoField).toContainText('Add logo');
      // Leave without saving.
      await page.goto('/admin?tab=brands');

      // ---- Product photos (new product, nothing saved).
      await page.goto('/admin/products/new');
      const productBox = page.locator('.file-drop.image-uploader__drop');
      await expect(productBox).toBeVisible({ timeout: 30_000 });
      await expect(productBox).toContainText('JPG, PNG, WebP or AVIF, max 10MB each');
      await expectHint(productBox, device.touch);
      expect(await opensChooser(page, productBox.locator('.image-uploader__icon')), 'the product box opens the chooser').toBe(true);
      await shot(page, `product-images-${device.width}`, productBox);

      // ---- A category's picture (opened for editing, not saved).
      await page.goto('/admin?tab=categories');
      const kebab = page.getByRole('button', { name: /^Actions for / }).first();
      await expect(kebab).toBeVisible({ timeout: 30_000 });
      await kebab.click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
      const categoryBox = page.locator('.file-drop.admin-image-picker__drop').first();
      await expect(categoryBox).toBeVisible({ timeout: 15_000 });
      await expectHint(categoryBox, device.touch);
      expect(await opensChooser(page, categoryBox.locator('.admin-image-picker__preview')), 'the category picture opens the chooser').toBe(true);
      await shot(page, `category-image-${device.width}`, categoryBox);
    });
  });
}
