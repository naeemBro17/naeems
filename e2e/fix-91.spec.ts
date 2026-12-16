import { mkdirSync, readFileSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';
import { signInAsTestCustomer } from './helpers/auth';
import { rowResult, runSql, sqlError, supabaseCli } from './helpers/sqlRunner';

// Fix 91.
// Part 1: admin New order saves exactly the prices on the screen (a live
// campaign's sale price, a typed price, Free); website orders still ignore
// any price the browser sends. The database rules run in e2e/sql/fix-91.sql
// (one transaction, always rolled back, made-up products only). The screen
// test uses a made-up product in a made-up campaign that exist only inside
// the test browser; Create order is answered in the browser, so no order is
// written to Supabase and there is nothing to clean up.

test.use({ serviceWorkers: 'block' });

const SHOTS = 'reports/fix-91-screens';

const ID = {
  sale: '00000000-0000-4000-8000-0000000091a1',
  plain: '00000000-0000-4000-8000-0000000091a2',
  order: '00000000-0000-4000-8000-0000000091d1',
};

let admin: TestSession | null = null;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  if (E2E_ADMIN_EMAIL && E2E_ADMIN_PASSWORD) admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) };
}

async function mockRpc(page: Page, fn: string, reply: (args: Record<string, unknown>) => unknown): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  await page.route(new RegExp(`/rest/v1/rpc/${fn}(\\?|$)`), async (route: Route) => {
    const args = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push(args);
    await route.fulfill(json(reply(args)));
  });
  return calls;
}

/* ------------------------------------------------------------- Part 1 */

test('Part 1 database: admin order prices, website order ignores browser prices (one rolled-back transaction)', async () => {
  test.setTimeout(240_000);
  test.skip(supabaseCli() === null, 'The Supabase command line is not on this computer.');
  test.skip(!E2E_ADMIN_EMAIL || !E2E_EMAIL, 'Needs the test accounts in .env.e2e.');
  // The migration runs first in the same transaction (safe to run more
  // than once), so this works before and after Naeem has run it.
  const migration = readFileSync('supabase/migration-083-fix91-admin-order-campaign-price.sql', 'utf8')
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '');
  const script = readFileSync('e2e/sql/fix-91.sql', 'utf8')
    .replaceAll('{{ADMIN_EMAIL}}', E2E_ADMIN_EMAIL)
    .replaceAll('{{CUSTOMER_EMAIL}}', E2E_EMAIL);
  const output = await runSql(`BEGIN;\n${migration}\n${script}`);
  const results = rowResult<{ name: string; ok: boolean; detail: string }[]>(output);
  expect(results, sqlError(output) ?? 'no result').not.toBeNull();
  const failed = (results ?? []).filter((r) => !r.ok).map((r) => `${r.name} → ${r.detail}`);
  expect(failed).toEqual([]);
  expect((results ?? []).length).toBeGreaterThanOrEqual(13);
});

/** The real product list plus two made-up products (no photos). */
async function withMadeUpProducts(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/products_view\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json()) as Record<string, unknown>[];
    const base = rows[0] ?? {};
    const make = (over: Record<string, unknown>) => ({
      ...base,
      image_url: null,
      image_urls: [],
      image_urls_thumb: [],
      is_active: true,
      offer_price: null,
      wholesale_price: null,
      region: '',
      size: '',
      stock_status: 'in_stock',
      stock_quantity: 20,
      ...over,
    });
    rows.unshift(
      make({ id: ID.sale, slug: 'f91-sale-gel', name: 'F91 Sale Gel', retail_price: 999, offer_price: 749 }),
      make({ id: ID.plain, slug: 'f91-plain-serum', name: 'F91 Plain Serum', retail_price: 900 })
    );
    await route.fulfill({ response, json: rows });
  });
}

function liveCampaign() {
  return {
    id: 'f91-campaign',
    name: 'F91 Fest',
    slug: 'f91-fest',
    style: 'plain',
    discount_mode: 'own_price',
    percent: null,
    starts_at: new Date(Date.now() - 3600_000).toISOString(),
    ends_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
    items: [{ product_id: ID.sale, variant_id: null, campaign_price: 740, sort_order: 0 }],
  };
}

test('Part 1 screen: Create order sends the campaign price and the typed price exactly as shown', async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(!admin, 'Needs the admin test account in .env.e2e.');
  if (!admin) return;
  await page.setViewportSize({ width: 390, height: 844 });
  await useSessionInPage(page, admin);
  await withMadeUpProducts(page);
  await mockRpc(page, 'live_campaigns', () => [liveCampaign()]);
  await mockRpc(page, 'admin_find_customers_v2', () => []);
  await page.route(/\/functions\/v1\/steadfast/, (route) => route.fulfill(json({ ok: false })));
  const creates = await mockRpc(page, 'admin_create_order_v2', () => [{ order_id: ID.order, order_number: 'NM-9191' }]);
  page.on('dialog', (dialog) => void dialog.accept());

  // The form filled from a draft on this device (Fix 96: put back by itself,
  // without prices): the sale product at the price the screen offers; the
  // other product's price is typed after.
  const key = `naeems.newOrderDraft.${admin.userId}`;
  // Written from another page: the open form would save its own draft over it.
  await page.goto('/admin');
  await expect(page.locator('main')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(
    ([k, sale, plain]) => {
      const address = { fullName: 'E2E F91 Buyer', phone: '01799000911', division: '', district: '', thana: '', fullAddress: 'House 91' };
      const line = (productId: string) => ({ productId, variantId: null, quantity: 1, soldUnit: null, hadCustomPrice: false });
      const data = {
        source: 'facebook', address, altPhone: '', pickedCustomer: null, customerQuery: '', lines: [line(sale), line(plain)],
        zone: 'inside_dhaka', zoneTouched: false, zoneFromSource: false, feeInput: '70', orderDiscountInput: '0', discountReason: null, discountNote: '',
        paidNowInput: '', paidMethod: null, paidTrxId: '', collectMode: 'cod', markDelivered: false, adminNote: '',
      };
      localStorage.setItem(k, JSON.stringify({ v: 2, savedAt: Date.now() - 60_000, data }));
    },
    [key, ID.sale, ID.plain]
  );
  await page.goto('/admin/orders/new');
  await expect(page.getByTestId('new-order-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('new-order-draft-bar')).toContainText('Draft restored.', { timeout: 30_000 });
  const lines = page.getByTestId('new-order-line');
  await expect(lines).toHaveCount(2);
  // The sale product's price on the screen is the campaign price.
  await expect(lines.filter({ hasText: 'F91 Sale Gel' })).toContainText(/৳\s?740/);
  await expect(lines.filter({ hasText: 'F91 Sale Gel' }).locator('.manual-order-line__list-price')).toHaveCount(0);
  await expect(lines.filter({ hasText: 'F91 Sale Gel' }).locator('.manual-order-line__price-input')).toHaveValue('740');

  await lines.filter({ hasNotText: 'F91 Sale Gel' }).locator('.manual-order-line__price-input').fill('555');
  await page.getByTestId('f96-bar-create').click();
  await expect.poll(() => creates.length).toBe(1);
  const items = creates[0].p_items as { product_id: string; sold_price: number | null }[];
  const sent = new Map(items.map((i) => [i.product_id, i.sold_price]));
  expect(sent.get(ID.sale), 'campaign price sent as shown (was "none" before Fix 91)').toBe(740);
  expect(sent.get(ID.plain), 'typed price sent as typed').toBe(555);
  // The screen total is kept for the order page's safety-net check.
  await expect
    .poll(() => page.evaluate((id) => sessionStorage.getItem(`naeems.screenTotal.${id}`), ID.order))
    .toBe(String(740 + 555 + 70));
});

/* ------------------------------------------------------------- Part 2 */

test('Part 2 Home: the Sales card shows the Orders-tab Sales (delivery included) and its order count', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(!admin, 'Needs the admin test account in .env.e2e.');
  if (!admin) return;
  await page.setViewportSize({ width: 390, height: 844 });
  // The real dashboard answer, with known Sales numbers put in (the shape
  // migration-084 returns) so the card can be checked exactly.
  await page.route(/\/rest\/v1\/rpc\/money_dashboard(\?|$)/, async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown> & { summary: { profit: Record<string, number> } };
    body.summary.profit.expenses = 1000;
    body.sales = { sales: 40000, orders: 17 };
    await route.fulfill({ response, json: body });
  });
  await useSessionInPage(page, admin);
  await page.goto('/admin');
  await expect(page.getByTestId('dash-sales-value')).toHaveText('৳40,000', { timeout: 30_000 });
  await expect(page.getByTestId('dash-sales')).toContainText('17 orders');
  // Expenses "% of sales" uses the same Sales: 1,000 of 40,000 = 2.5%.
  await expect(page.getByTestId('dash-expense-ratio')).toHaveText('2.5% of sales');
});

/* ------------------------------------------------------------- Part 3 */

const SALE = { id: ID.sale, slug: 'f91-sale-gel', name: 'F91 Sale Gel', retail: 999, offer: 749, campaign: 740 };

/** The shop's product reads with the made-up sale product added (no photos). */
async function withShopSaleProduct(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/products_view(\?|$)/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const url = new URL(route.request().url());
    const slug = url.searchParams.get('slug');
    const idFilter = url.searchParams.get('id');
    if (slug && !slug.includes(SALE.slug)) return route.fallback();
    if (idFilter && !idFilter.includes(SALE.id)) return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json();
    const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [body as Record<string, unknown>];
    const template = rows[0] ?? {};
    const fake: Record<string, unknown> = { ...template };
    for (const key of Object.keys(fake)) {
      if (/image|video|photo/i.test(key)) fake[key] = Array.isArray(fake[key]) ? [] : null;
    }
    Object.assign(fake, {
      id: SALE.id, sku: 'F91-SALE', slug: SALE.slug, name: SALE.name, retail_price: SALE.retail, offer_price: SALE.offer,
      is_active: true, stock_status: 'in_stock', stock_quantity: 40, keep_selling: false, brand_id: null, is_featured: false,
    });
    const answer = slug || (idFilter && !idFilter.includes(',')) ? [fake] : [fake, ...rows];
    const single = (route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object');
    await route.fulfill({ response, json: single ? fake : answer });
  });
}

function freeDeliveryCampaign() {
  return {
    ...liveCampaign(),
    free_delivery_from: 3000,
    items: [{ product_id: SALE.id, variant_id: null, campaign_price: SALE.campaign, sort_order: 0 }],
  };
}

async function barOverlap(page: Page, other: string): Promise<number> {
  return page.evaluate((sel) => {
    const bar = document.querySelector('[data-testid="free-delivery-bar"]')?.getBoundingClientRect();
    const el = document.querySelector(sel)?.getBoundingClientRect();
    if (!bar || !el || el.width === 0 || el.height === 0) return 0;
    const w = Math.min(bar.right, el.right) - Math.max(bar.left, el.left);
    const h = Math.min(bar.bottom, el.bottom) - Math.max(bar.top, el.top);
    return w > 0 && h > 0 ? Math.round(w * h) : 0;
  }, other);
}

test('Part 3: the free delivery bar is off the intro and sign-in screens; 360 px pictures of every place it shows', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 760 });
  await withShopSaleProduct(page);
  await mockRpc(page, 'live_campaigns', () => [freeDeliveryCampaign()]);
  await page.goto('/');
  await page.evaluate((s) => {
    localStorage.setItem(
      'nph_cart',
      JSON.stringify([{ productId: s.id, variantId: null, variantLabel: null, quantity: 1, priceAtAdd: s.campaign, saleCampaignId: 'f91-campaign' }])
    );
  }, SALE);

  const seen: string[] = [];
  const shoot = async (name: string, path: string, others: string[]) => {
    await page.goto(path);
    await expect(page.getByTestId('free-delivery-bar')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(700);
    const notes: string[] = [];
    for (const sel of others) notes.push(`${sel}: ${await barOverlap(page, sel)} px² covered`);
    seen.push(`${name} (${path}): ${notes.join(', ') || 'no main bottom button'}`);
    await page.screenshot({ path: `${SHOTS}/part3-${name}-360.png` });
  };

  await shoot('home', '/', ['[data-testid="bottom-nav"]']);
  await shoot('shop', '/shop', ['[data-testid="bottom-nav"]']);
  await shoot('product', `/product/${SALE.slug}`, ['[data-testid="buy-bar"]', '[data-testid="buy-bar-action"]', '[data-testid="bottom-nav"]']);
  // Scrolled: the sticky buy bar comes up and the bar moves above it.
  await page.evaluate(() => window.scrollBy({ top: 900, behavior: 'instant' }));
  await expect(page.getByTestId('buy-bar')).toBeVisible();
  await page.waitForTimeout(700);
  seen.push(
    `product scrolled: buy bar ${await barOverlap(page, '[data-testid="buy-bar"]')} px² covered, ` +
      `its button ${await barOverlap(page, '[data-testid="buy-bar-action"]')} px² covered`
  );
  await page.screenshot({ path: `${SHOTS}/part3-product-scrolled-360.png` });
  await shoot('search', '/search', ['[data-testid="bottom-nav"]']);
  await shoot('wishlist', '/wishlist', ['[data-testid="bottom-nav"]']);

  // The signed-out Account page: the intro (slide button), then sign-in.
  await page.goto('/account');
  await expect(page.locator('.b68-slide')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(700);
  await expect(page.getByTestId('free-delivery-bar')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/part3-account-intro-360.png` });
  seen.push('account intro (/account, signed out): bar hidden');
  console.log(`Fix 91 Part 3 bar check:\n${seen.join('\n')}`);
});

/* ------------------------------------------------------------- Part 4 */

const ALL_LINKS: Record<string, string> = {
  social_facebook_url: 'https://facebook.com/f91-test-page',
  social_group_url: 'https://facebook.com/groups/f91-test-group',
  social_youtube_url: 'https://youtube.com/@f91-test',
  social_instagram_url: 'https://instagram.com/f91-test',
  social_threads_url: 'https://threads.net/@f91-test',
  expert_whatsapp_url: '8801700000091',
};

/** The shop settings with made-up social links (this test browser only;
 *  nothing is written to the live settings). */
async function withSocialLinks(page: Page, links: Record<string, string>): Promise<void> {
  await page.route(/\/rest\/v1\/app_settings\?/, async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) return route.fulfill({ response });
    const keys = Object.keys(ALL_LINKS);
    const kept = (rows as { key: string; value: string | null }[]).filter((r) => !keys.includes(r.key));
    const added = keys.map((key) => ({ key, value: links[key] ?? '' }));
    await route.fulfill({ response, json: [...kept, ...added] });
  });
}

async function setScheme(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, scheme);
}

async function toPageEnd(page: Page): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(500);
  }
}

async function closeCampaignPopup(page: Page): Promise<void> {
  // The live campaign's pop-up shows 1.5 s after a page opens.
  await page.waitForTimeout(2000);
  const close = page.getByTestId('winter-popup-close');
  if (await close.isVisible().catch(() => false)) {
    await close.click();
    await expect(close).toHaveCount(0);
  }
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
}

async function checkSixIcons(page: Page): Promise<void> {
  const social = page.locator('.f91-social');
  await expect(social.locator('.f91-social__cap')).toHaveText('FOLLOW US');
  await expect(social.locator('.f91-social__name')).toHaveText(['Facebook', 'Group', 'YouTube', 'WhatsApp', 'Instagram', 'Threads']);
  const items = social.locator('a.f91-social__item');
  await expect(items).toHaveCount(6);
  for (let i = 0; i < 6; i += 1) {
    await expect(items.nth(i)).toHaveAttribute('target', '_blank');
    await expect(items.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(social.getByRole('link', { name: "NAEEM'S on Facebook" })).toHaveAttribute('href', ALL_LINKS.social_facebook_url);
  await expect(social.getByRole('link', { name: "NAEEM'S on Group" })).toHaveAttribute('href', ALL_LINKS.social_group_url);
  await expect(social.getByRole('link', { name: "NAEEM'S on WhatsApp" })).toHaveAttribute('href', /^https:\/\/wa\.me\/8801700000091/);
  // Two rows of three.
  const tops = await items.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops.slice(0, 3)).size, 'row 1 lines up').toBe(1);
  expect(new Set(tops.slice(3)).size, 'row 2 lines up').toBe(1);
  expect(tops[3]).toBeGreaterThan(tops[0]);
  // Order: FOLLOW US, then the policy links, then the copyright line.
  const order = await page.evaluate(() => {
    const top = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().top ?? -1;
    return [top('.f91-social'), top('.site-footer__links'), top('.site-footer__copy')];
  });
  expect(order[0]).toBeLessThan(order[1]);
  expect(order[1]).toBeLessThan(order[2]);
  await expect(page.locator('.site-footer__copy')).toHaveText(`© ${new Date().getFullYear()} NAEEM'S · Authentic skincare`);
}

test.describe('Part 4: FOLLOW US in the footer', () => {
  // One after another: two sign-ins of the same test customer at the same
  // moment can leave one page on the loading screen.
  test.describe.configure({ mode: 'serial' });
  test.skip(!E2E_EMAIL, 'Needs the test customer in .env.e2e.');

  for (const scheme of ['light', 'dark'] as const) {
    test(`Account bottom, all six links, ${scheme}, 360 px; no "About and policies" card`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 360, height: 760 });
      await withSocialLinks(page, ALL_LINKS);
      await signInAsTestCustomer(page);
      await page.goto('/account');
      await expect(page.getByTestId('account-more')).toBeVisible({ timeout: 30_000 });
      await setScheme(page, scheme);
      await expect(page.getByText('About and policies', { exact: true })).toHaveCount(0);
      await expect(page.getByTestId('account-dark-mode')).toBeVisible();
      await checkSixIcons(page);
      for (const label of ['About us', 'Delivery info', 'Return policy', 'Terms', 'Privacy policy']) {
        await expect(page.locator('.site-footer__links').getByRole('link', { name: label, exact: true })).toBeAttached();
      }
      await toPageEnd(page);
      await noSideScroll(page);
      await page.screenshot({ path: `${SHOTS}/part4-account-bottom-${scheme}-360.png` });
    });

    test(`Home bottom above the tab bar, ${scheme}, 360 px`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 360, height: 760 });
      await withSocialLinks(page, ALL_LINKS);
      await page.goto('/');
      await expect(page.getByTestId('home-page')).toBeVisible({ timeout: 30_000 });
      await closeCampaignPopup(page);
    await closeCampaignPopup(page);
      await setScheme(page, scheme);
      await expect(page.locator('.f91-social')).toBeAttached({ timeout: 20_000 });
      await toPageEnd(page);
      await checkSixIcons(page);
      // The bottom tab bar never covers the footer: the copyright line ends
      // at least 8 px above the bar's highest point.
      const gap = await page.evaluate(() => {
        const copy = document.querySelector('.site-footer__copy')?.getBoundingClientRect();
        const nav = document.querySelector('[data-testid="bottom-nav"]');
        if (!copy || !nav) return null;
        // The bar and everything on it (the flame button pokes up above it).
        const tops = [nav, ...Array.from(nav.querySelectorAll('*'))].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0).map((r) => r.top);
        return Math.round(Math.min(...tops) - copy.bottom);
      });
      expect(gap, 'space between the copyright line and the tab bar').not.toBeNull();
      expect(gap ?? -1).toBeGreaterThanOrEqual(8);
      await noSideScroll(page);
      await page.screenshot({ path: `${SHOTS}/part4-home-bottom-${scheme}-360.png` });
    });
  }

  test('three links filled: only those icons, filled from the left; none filled: no FOLLOW US', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 360, height: 760 });
    await withSocialLinks(page, {
      social_facebook_url: ALL_LINKS.social_facebook_url,
      social_youtube_url: ALL_LINKS.social_youtube_url,
      social_instagram_url: ALL_LINKS.social_instagram_url,
    });
    await page.goto('/');
    await expect(page.getByTestId('home-page')).toBeVisible({ timeout: 30_000 });
    await closeCampaignPopup(page);
    await expect(page.locator('.f91-social')).toBeAttached({ timeout: 20_000 });
    await toPageEnd(page);
    await expect(page.locator('.f91-social__name')).toHaveText(['Facebook', 'YouTube', 'Instagram']);
    const tops = await page.locator('a.f91-social__item').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(tops).size, 'one row').toBe(1);
    await page.screenshot({ path: `${SHOTS}/part4-home-three-links-light-360.png` });

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await withSocialLinks(page, {});
    await page.reload();
    await expect(page.getByTestId('home-page')).toBeVisible({ timeout: 30_000 });
    await closeCampaignPopup(page);
    await expect(page.locator('.site-footer__copy')).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('.f91-social')).toHaveCount(0);
  });
});
