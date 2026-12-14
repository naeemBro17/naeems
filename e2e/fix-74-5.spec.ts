import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';

// Fix 74.5: the Winter campaign (home banner and the one-time pop-up). Read
// only: the live campaign is answered here, nothing is saved. The model
// picture comes from public/ (the preview server), never from Supabase.

const SHOTS = 'reports/fix-74-5';
const SLUG = 'winter-fest-test';

// Fix 92: this file is about the campaign pop-up, so it shows (other tests start with it closed).
test.use({ serviceWorkers: 'block', campaignPopup: 'show' });

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

/** Answers live_campaigns with one Winter campaign holding the shop's first active product. */
async function winterCampaign(page: Page): Promise<void> {
  let gotId: (id: string) => void = () => undefined;
  const firstId = new Promise<string>((resolve) => {
    gotId = resolve;
  });
  page.on('response', async (res) => {
    if (!/\/rest\/v1\/products_view(\?|$)/.test(res.url()) || res.request().method() !== 'GET') return;
    try {
      const body: unknown = await res.json();
      if (!Array.isArray(body)) return;
      const row = (body as { id?: string; is_active?: boolean }[]).find((p) => p.id && p.is_active !== false);
      if (row?.id) gotId(row.id);
    } catch {
      // Not JSON: ignore.
    }
  });
  await page.route(/\/rest\/v1\/rpc\/live_campaigns(\?|$)/, async (route: Route) => {
    const id = await Promise.race([firstId, new Promise<string>((r) => setTimeout(() => r('00000000-0000-4000-8000-000000000001'), 10_000))]);
    const now = Date.now();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: '00000000-0000-4000-8000-000000000745',
          name: 'Winter Fest 12.12',
          slug: SLUG,
          style: 'winter',
          discount_mode: 'percent',
          percent: 17,
          starts_at: new Date(now - 3_600_000).toISOString(),
          ends_at: new Date(now + 3 * 86_400_000).toISOString(),
          items: [{ product_id: id, variant_id: null, campaign_price: null, sort_order: 0 }],
        },
      ]),
    });
  });
}

async function open(page: Page, path: string, theme: 'light' | 'dark' = 'light'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  await winterCampaign(page);
  await page.goto(path);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
}

/** Orange (#FF7A45 family) colours inside one part of the screen: text, background, border, fill, stroke. */
async function orangeCount(page: Page, testId: string): Promise<number> {
  return page.evaluate((id) => {
    const isOrange = (c: string) => {
      const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c);
      return m !== null && Number(m[1]) > 230 && Number(m[2]) > 80 && Number(m[2]) < 140 && Number(m[3]) < 90;
    };
    let n = 0;
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (!root) return -1;
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      const s = getComputedStyle(el);
      for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke, s.backgroundImage]) if (isOrange(c)) n += 1;
    }
    return n;
  }, testId);
}

test('pop-up: shows once with 12.12 across the model, no orange, closes and stays closed', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '/');
  const pop = page.getByTestId('winter-popup');
  await expect(pop).toBeVisible({ timeout: 8_000 });
  await expect(pop.locator('.wpop__big')).toHaveText('12.12');
  await expect(pop.locator('.wpop__kick')).toHaveText('Winter Fest');
  expect(await pop.locator('.wpop__kick').evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase');
  expect(await orangeCount(page, 'winter-popup'), 'no orange in the pop-up').toBe(0);
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/popup-phone.png` });
  await page.getByTestId('winter-popup-close').click();
  await expect(pop).toBeHidden({ timeout: 3_000 });
  await page.reload();
  await page.waitForTimeout(3_000);
  await expect(pop).toHaveCount(0);
});

test('pop-up: tapping the picture opens the campaign page', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '/');
  await expect(page.getByTestId('winter-popup')).toBeVisible({ timeout: 8_000 });
  await page.getByTestId('winter-popup-open').click();
  await expect(page).toHaveURL(new RegExp(`/campaign/${SLUG}$`), { timeout: 5_000 });
  await expect(page.getByTestId('winter-popup')).toHaveCount(0);
});

test('home card: winter banner with the model, four timer boxes, no orange (light and dark)', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '/');
  await expect(page.getByTestId('winter-popup')).toBeVisible({ timeout: 8_000 });
  await page.getByTestId('winter-popup-close').click();
  await expect(page.getByTestId('winter-popup')).toBeHidden({ timeout: 3_000 });
  const card = page.getByTestId('campaign-card');
  await expect(card).toHaveAttribute('data-style', 'winter');
  const girl = card.locator('.wf-girl');
  await expect.poll(() => girl.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 5_000 }).toBeGreaterThan(0);
  for (const box of ['days', 'hrs', 'min', 'sec']) await expect(card.getByTestId(`cmp-${box}`)).toBeVisible();
  expect(await orangeCount(page, 'campaign-card'), 'no orange in the winter card').toBe(0);
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1_200);
  await card.screenshot({ path: `${SHOTS}/home-winter.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/home-winter-dark.png` });
});

test('campaign page hero in winter colours', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, `/campaign/${SLUG}`);
  const hero = page.getByTestId('campaign-hero');
  await expect(hero).toBeVisible({ timeout: 15_000 });
  await expect(hero).toHaveClass(/cmp-card--winter/);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/campaign-hero-winter.png` });
});

test('reduced motion: the pop-up still opens and closes', async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, '/');
  const pop = page.getByTestId('winter-popup');
  await expect(pop).toBeVisible({ timeout: 8_000 });
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden({ timeout: 3_000 });
});
