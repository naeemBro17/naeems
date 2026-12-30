import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { passwordSession, select, useSessionInPage, type TestSession } from './helpers/api';
import { signInAsTestCustomer } from './helpers/auth';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';

// Fix 72.7: Shop by concern with a photo (design A), Best sellers next to
// "Picked for you", My skin with five picks and only real skin concerns,
// and "Complete your routine" rules with the same category on both sides
// (stacked on a phone).
//
// Nothing is written to Supabase: settings, the customer's skin answers and
// product tags are answered in this test browser, every save is caught
// here. The concern photos are drawn here (no Storage file is downloaded).

test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

const SHOTS = 'reports/fix-72-7-screens';
const PHOTO = 'https://e2e-photos.test/concern-acne.svg';

let admin: TestSession;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function phone(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
}

/** A soft 4:3 picture standing in for Naeem's photo. */
async function photos(page: Page): Promise<void> {
  await page.route('https://e2e-photos.test/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#f3d9cf"/><stop offset="1" stop-color="#c98f7a"/></linearGradient></defs>' +
        '<rect width="400" height="300" fill="url(#g)"/><circle cx="200" cy="150" r="70" fill="#fff" opacity="0.35"/></svg>',
    })
  );
}

/** app_settings: `values` on top of the live rows; saves recorded here. */
async function settings(page: Page, values: Record<string, string>): Promise<Record<string, string>[]> {
  const store: Record<string, string> = { ...values };
  const saves: Record<string, string>[] = [];
  await page.route(/\/rest\/v1\/app_settings(\?|$)/, async (route: Route) => {
    const method = route.request().method();
    if (method === 'POST') {
      const rows = route.request().postDataJSON() as { key: string; value: string }[];
      const saved: Record<string, string> = {};
      for (const r of rows) {
        store[r.key] = r.value;
        saved[r.key] = r.value;
      }
      saves.push(saved);
      return route.fulfill({ status: 201, body: '' });
    }
    if (method !== 'GET') return route.fallback();
    const res = await route.fetch();
    const rows = ((await res.json()) as { key: string; value: string }[]).filter((r) => !(r.key in store));
    for (const [key, value] of Object.entries(store)) rows.push({ key, value });
    await route.fulfill({ response: res, json: rows });
  });
  return saves;
}

/** Any database write no mock answered fails the test. */
async function noWrites(page: Page): Promise<string[]> {
  const blocked: string[] = [];
  await page.route(/\/rest\/v1\//, async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const isRead = method === 'GET' || method === 'HEAD' || (method === 'POST' && req.url().includes('/rpc/'));
    if (isRead) return route.fallback();
    blocked.push(`${method} ${req.url()}`);
    return route.abort();
  });
  return blocked;
}

async function skinProfile(page: Page, skin: { skin_type: string | null; skin_concerns: string[]; skin_wants: string[] }): Promise<void> {
  await page.route(/\/rest\/v1\/profiles(\?|$)/, async (route: Route) => {
    const method = route.request().method();
    if (method === 'PATCH') return route.fulfill({ status: 204, body: '' });
    if (method !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json().catch(() => null);
    const extra = { ...skin, skin_saved_at: null };
    const merged = Array.isArray(body)
      ? body.map((r: Record<string, unknown>) => ({ ...r, ...extra }))
      : body && typeof body === 'object'
        ? { ...(body as Record<string, unknown>), ...extra }
        : body;
    await route.fulfill({ response, json: merged });
  });
}

/** Four live in-stock products tagged Acne (this browser only), the rest untagged. */
async function acneProducts(page: Page): Promise<void> {
  const res = await select<{ id: string }[]>(
    null,
    'products_view?select=id&is_active=eq.true&stock_status=eq.in_stock&stock_quantity=is.null&order=name.asc&limit=4'
  );
  const ids = new Set((res.data ?? []).map((r) => r.id));
  expect(ids.size).toBe(4);
  await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json().catch(() => null);
    if (!Array.isArray(body)) return route.fulfill({ response });
    const rows = (body as Record<string, unknown>[]).map((row) =>
      ids.has(String(row.id)) ? { ...row, skin_conditions: ['Acne'] } : { ...row, skin_conditions: [], skin_types: [] }
    );
    await route.fulfill({ response, json: rows });
  });
}

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, scheme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-390-${scheme}.png` });
  }
}

const HOME_CONCERNS = JSON.stringify([
  { name: 'Acne', line: 'Clear and calm', colour: 'rose', photo: PHOTO },
  { name: 'Dark Spots', line: '', colour: 'sand' },
  { name: 'Anti aging', line: '', colour: 'lilac', photo: PHOTO },
]);

test('Home: a concern with a photo shows design A (4:3 photo, about two per phone); one without stays the coloured card', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  await photos(page);
  await settings(page, { home_show_concerns: '1', home_concerns: HOME_CONCERNS });
  await page.goto('/');
  const section = page.getByTestId('home-concerns');
  await expect(section).toBeVisible({ timeout: 30_000 });
  const cards = section.locator('.b71-cc');
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toHaveClass(/b71-cc--photo/);
  await expect(cards.nth(1)).not.toHaveClass(/b71-cc--photo/);
  await expect(cards.nth(1).locator('img')).toHaveCount(0);
  // Empty short lines get the defaults; Naeem's own line stays.
  await expect(cards.nth(0)).toContainText('Clear and calm');
  await expect(cards.nth(1)).toContainText('Fade the marks');
  await expect(cards.nth(2)).toContainText('Firm and smooth');

  const img = cards.nth(0).locator('img.b71-cc__photo');
  await expect(img).toHaveAttribute('loading', 'lazy');
  await expect(img).toHaveAttribute('src', PHOTO);
  const box = await img.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(Math.abs(box.width / box.height - 4 / 3)).toBeLessThan(0.05);
    // 46% of the row: about two cards on a 390px phone.
    expect(box.width).toBeGreaterThan(150);
    expect(box.width).toBeLessThan(190);
  }
  // The row still lets the page scroll up and down.
  expect(await section.locator('.b71-hscroll').evaluate((el) => getComputedStyle(el).touchAction)).toContain('pan-y');

  await section.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await expect(img).toHaveJSProperty('complete', true);
  await shoot(page, 'home-concerns');
  // A tap does what it did before: the shop filtered by the concern.
  await expect(cards.nth(0)).toHaveAttribute('href', '/shop?concern=Acne');
  expect(blocked).toEqual([]);
});

test('Home: a customer with My skin sees "Picked for you" and Best sellers below it', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  await acneProducts(page);
  await skinProfile(page, { skin_type: null, skin_concerns: ['Acne', 'Razor'], skin_wants: [] });
  await signInAsTestCustomer(page);
  await page.goto('/');
  const picked = page.getByTestId('home-picked');
  const best = page.getByTestId('home-best');
  await expect(picked).toBeVisible({ timeout: 30_000 });
  await expect(best).toBeVisible();
  // Razor is hidden from My skin, so it is not part of the line.
  await expect(picked.locator('.b72-pf-line')).toHaveText('For acne');
  const [p, b] = [await picked.boundingBox(), await best.boundingBox()];
  // Fix 167: Best sellers now stands above "Picked for you".
  expect(p && b && b.y < p.y).toBe(true);
  expect(await best.getByTestId('best-seller-card').count()).toBeLessThanOrEqual(12);
  // The order is kept while she looks (re-renders do not reshuffle).
  const names = () => best.getByTestId('best-seller-card').locator('.b71-pc__n').allTextContents();
  const first = await names();
  await page.evaluate(() => window.scrollBy(0, 200));
  await page.waitForTimeout(500);
  expect(await names()).toEqual(first);

  await picked.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -60));
  await shoot(page, 'home-picked-and-best');
  expect(blocked).toEqual([]);
});

test('My skin: five picks, product types (Razor, Sheet Mask) not offered, a saved hidden one stays saved', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  await noWrites(page);
  await settings(page, {
    concern_list: JSON.stringify(['Acne', 'Hyperpigmentation', 'Dark Spots', 'Anti aging', 'Sensitive', 'Redness', 'Razor', 'Sheet Mask', 'Aloe Vera']),
  });
  const patches: Record<string, unknown>[] = [];
  await page.route(/\/rest\/v1\/profiles(\?|$)/, async (route: Route) => {
    const method = route.request().method();
    if (method === 'PATCH') {
      patches.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ status: 204, body: '' });
    }
    if (method !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json().catch(() => null);
    const extra = { skin_type: 'Oily', skin_concerns: ['Razor', 'Acne'], skin_wants: [], skin_saved_at: null };
    const merged = Array.isArray(body)
      ? body.map((r: Record<string, unknown>) => ({ ...r, ...extra }))
      : body && typeof body === 'object'
        ? { ...(body as Record<string, unknown>), ...extra }
        : body;
    await route.fulfill({ response, json: merged });
  });
  await signInAsTestCustomer(page);
  await page.goto('/my-skin');
  const chips = page.getByTestId('my-skin-concerns');
  await expect(chips).toBeVisible({ timeout: 30_000 });
  await expect(chips.locator('button')).toHaveText(['Acne', 'Hyperpigmentation', 'Dark Spots', 'Anti aging', 'Sensitive', 'Redness']);
  await expect(page.getByText('Pick up to five.')).toBeVisible();
  for (const name of ['Hyperpigmentation', 'Dark Spots', 'Anti aging', 'Sensitive']) await chips.getByRole('button', { name }).click();
  await chips.getByRole('button', { name: 'Redness' }).click();
  await expect(chips.getByRole('button', { name: 'Redness' })).toHaveAttribute('aria-pressed', 'false');
  await expect(chips.locator('button[aria-pressed="true"]')).toHaveCount(5);
  await page.waitForTimeout(400);
  await shoot(page, 'my-skin');
  await page.getByTestId('my-skin-save').click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0].skin_concerns).toEqual(['Razor', 'Acne', 'Hyperpigmentation', 'Dark Spots', 'Anti aging', 'Sensitive']);
});

test('Admin: "Complete your routine" stacks on a phone; My skin concerns switches (product types start off)', async ({ page }) => {
  test.setTimeout(90_000);
  await phone(page);
  const blocked = await noWrites(page);
  const saves = await settings(page, {
    concern_list: JSON.stringify(['Acne', 'Dark Spots', 'Razor', 'Sheet Mask']),
  });
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=design&dset=routine');
  const rules = page.getByTestId('routine-rules');
  await expect(rules).toBeVisible({ timeout: 30_000 });
  await rules.getByRole('button', { name: '+ Add rule' }).click();
  const row = page.getByTestId('routine-rule').last();
  const [from, to] = [row.locator('select').nth(0), row.locator('select').nth(1)];
  // Stacked: both selects nearly the card's width, the second below the first.
  const [a, b, rowBox] = [await from.boundingBox(), await to.boundingBox(), await row.boundingBox()];
  expect(a && b && rowBox).toBeTruthy();
  if (a && b && rowBox) {
    expect(b.y).toBeGreaterThan(a.y + a.height);
    expect(a.width).toBeGreaterThan(rowBox.width - 50);
    expect(Math.abs(a.x - b.x)).toBeLessThan(2);
  }
  await expect(row.locator('.b72a-rule__down')).toBeVisible();
  await expect(row.locator('.b72a-rule__right')).toBeHidden();
  await to.selectOption(await from.inputValue());
  await row.scrollIntoViewIfNeeded();
  await shoot(page, 'routine-rules-phone');

  await page.goto('/admin?tab=design&dset=my-skin');
  const panel = page.getByTestId('my-skin-concerns-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  const sw = (name: string) => panel.getByRole('switch', { name: `Show ${name} in My skin` });
  await expect(sw('Acne')).toHaveAttribute('aria-checked', 'true');
  await expect(sw('Razor')).toHaveAttribute('aria-checked', 'false');
  await expect(sw('Sheet Mask')).toHaveAttribute('aria-checked', 'false');
  await shoot(page, 'my-skin-concerns-admin');
  await sw('Razor').click();
  await expect.poll(() => saves.length).toBe(1);
  expect(JSON.parse(saves[0].concern_list)).toEqual(['Acne', 'Dark Spots', { name: 'Razor', my_skin: true }, 'Sheet Mask']);
  await expect(sw('Razor')).toHaveAttribute('aria-checked', 'true');

  await page.goto('/admin?tab=design&dset=home-concerns');
  const concerns = page.getByTestId('home-concerns-panel');
  await expect(concerns).toBeVisible({ timeout: 30_000 });
  // Fix 89: the live first card may already have a photo (Change image).
  await expect(concerns.getByTestId('home-concern-photo').first()).toContainText(/Upload image|Change image/);
  await shoot(page, 'home-concerns-admin');
  expect(blocked).toEqual([]);
});
