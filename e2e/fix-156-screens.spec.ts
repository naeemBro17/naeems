import { mkdirSync } from 'node:fs';
import type { Page, Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';
import { passwordSession, useSessionInPage, type TestSession } from './helpers/api';

// Fix 156, at 390px in light and dark:
//  - Part C: a picked photo's tile shows a small 240 px preview (never the
//    full-size file) while it waits to be uploaded.
//  - Part D: Money's "Set buying prices" link is the readable admin text
//    colour, not orange and not the browser's default link blue / purple.
//
// NOTHING IS SAVED. The Money summary is answered in this browser with
// made-up numbers (the live money_summary / money_position are never
// called). Storage uploads are answered here and held, the product is never
// saved, and every other write is blocked (a call fails the test).

const SHOTS = 'reports/fix-156-frames';
const ORANGE = 'rgb(255, 122, 69)';

let admin: TestSession;
const realWrites: string[] = [];

test.skip(!E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD, 'Needs the admin test account in .env.e2e.');
test.use({ serviceWorkers: 'block', timezoneId: 'Asia/Dhaka' });

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  expect(realWrites.splice(0), 'no real write may reach the shop').toEqual([]);
});

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

async function open(page: Page, path: string, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* the page falls back to the system theme */
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme });
  await useSessionInPage(page, admin);
  await page.goto(path);
}

async function noSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll at 390px').toBeLessThanOrEqual(0);
}

/** Every write except the ones a test answers itself is refused and noted. */
async function blockWrites(page: Page, except: RegExp | null = null): Promise<void> {
  await page.route(/\/rest\/v1\/[a-z_/]+(\?|$)/, async (route) => {
    const req = route.request();
    const method = req.method();
    const url = req.url();
    if (method === 'GET' || method === 'HEAD') return route.fallback();
    // Reads made through rpc (POST) that never change anything.
    if (/\/rest\/v1\/rpc\//.test(url) && !/\/rpc\/(money_add|money_update|money_delete|money_place|money_save|inventory_set|inventory_save)/.test(url)) {
      return route.fallback();
    }
    if (except && except.test(url)) return route.fallback();
    realWrites.push(`${method} ${url}`);
    return route.abort();
  });
}

/* ------------------------------------------------------------------ Part D */

const PROFIT = {
  from: '2026-12-01', to: '2026-12-28', orders: 40, uncosted_orders: 3, items_missing_cost: 3, sales: 120000, cost: 70000, provisional: 0,
  delivery: 5200, courier: 4100, cost_adjustments: 0, locked_adjustments: 0, expenses: 9000, write_offs: 0, net_profit: 42100,
  profit_share: 0, your_profit: 42100, withdrawals: 0, left_in_business: 42100, owner_money_in: 0, not_shop_money: 0, count_differences: 0,
};

function moneySummary() {
  const accounts = [
    { account_id: 'a1', name: 'Cash', kind: 'cash', archived: false, balance: 13084 },
    { account_id: 'a2', name: 'bKash', kind: 'bkash', archived: false, balance: 27600 },
  ];
  return {
    profit: PROFIT,
    expenses_by_category: [{ category_id: 'c1', name: 'Packaging', amount: 9000 }],
    position: {
      start_date: '2026-11-13', accounts, accounts_total: 40684, with_steadfast: 0, steadfast_reported: 0, steadfast_reported_at: null,
      unplaced_payouts: [], to_receive: 12000, previous_balances: 0, customer_advances: 0, stock_value: 90000, goods_on_open_orders: 5000,
      open_orders_value: 9000, sold_without_stock: 0, to_give: 20000, to_give_investors: 0, to_give_suppliers: 20000, to_give_others: 0,
      to_give_courier: 0, have: 147684, owe: 20000, net_worth: 127684, paid_in_advance: 0,
      opening: { accounts: 30000, previous_balances: 0, stock: 80000, site_orders: 0, payables: 0, total: 110000 },
      since_start: PROFIT, outside_orders: 0, outside_fees: 0, outside_unmatched: 0, outside: 0,
      expected: 127684, difference: 0, balanced: true, first_wrong: null,
    },
    roi: { average_money: null, begin: null, end: null, percent: null },
    last_payout_account_id: null,
    confirmed: true,
    inventory_mode: true,
  };
}

/** WCAG contrast ratio of two "rgb(r, g, b)" colours. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = (c.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

for (const theme of ['light', 'dark'] as const) {
  test(`Part D: Money's "Set buying prices" link is readable text colour, not orange (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await blockWrites(page);
    await page.route(/\/rest\/v1\/rpc\/money_summary/, (route) => json(route, moneySummary()));
    await open(page, '/admin?tab=money', theme);
    const note = page.getByTestId('missing-cost-note').first();
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toContainText('3 delivered items have no cost');
    const link = note.getByTestId('missing-cost-link');
    await expect(link).toHaveText('Set buying prices');
    await link.scrollIntoViewIfNeeded();
    const look = await link.evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--adm-text)';
      el.parentElement?.appendChild(probe);
      const textToken = getComputedStyle(probe).color;
      probe.remove();
      // The colour behind the note: the first ancestor with a background.
      let bg = 'rgb(255, 255, 255)';
      for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
        const c = getComputedStyle(n).backgroundColor;
        if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') {
          bg = c;
          break;
        }
      }
      const s = getComputedStyle(el);
      return { color: s.color, textToken, bg, underline: s.textDecorationLine };
    });
    expect(look.color).toBe(look.textToken);
    expect(look.color).not.toBe(ORANGE);
    expect(look.color).not.toBe('rgb(0, 0, 238)');
    expect(look.color).not.toBe('rgb(85, 26, 139)');
    expect(look.underline).toContain('underline');
    expect(contrast(look.color, look.bg), `${look.color} on ${look.bg}`).toBeGreaterThanOrEqual(4.5);
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/money-set-buying-prices-390-${theme}.png` });
    await note.screenshot({ path: `${SHOTS}/money-set-buying-prices-note-390-${theme}.png` });
  });
}

/* ------------------------------------------------------------------ Part C */

/** A big, colourful PNG made in the page (1600 × 1200), as bytes. */
async function bigPhoto(page: Page, hue: number): Promise<Buffer> {
  const dataUrl = await page.evaluate((h) => {
    const c = document.createElement('canvas');
    c.width = 1600;
    c.height = 1200;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    const g = ctx.createLinearGradient(0, 0, 1600, 1200);
    g.addColorStop(0, `hsl(${h}, 70%, 55%)`);
    g.addColorStop(1, `hsl(${(h + 60) % 360}, 70%, 35%)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 1600, 1200);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.arc(800, 600, 360, 0, Math.PI * 2);
    ctx.fill();
    return c.toDataURL('image/png');
  }, hue);
  return Buffer.from(dataUrl.split(',')[1] ?? '', 'base64');
}

for (const theme of ['light', 'dark'] as const) {
  test(`Part C: picked photos show 240 px previews while they wait, then the uploaded copy (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(180_000);
    // Storage uploads are answered here and held until the test lets them
    // go; nothing reaches Storage. The product is never saved.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let uploads = 0;
    await page.route(/\/storage\/v1\/object\/(?!public\/|sign\/|list\/|info\/)/, async (route) => {
      const method = route.request().method();
      if (method === 'DELETE') return json(route, []);
      if (method !== 'POST' && method !== 'PUT') return route.fallback();
      uploads += 1;
      await held;
      return json(route, { Key: 'product-images/test', Id: 'e2e' });
    });
    await blockWrites(page);
    await open(page, '/admin/products/new', theme);
    const input = page.getByLabel('Choose product image files');
    await expect(input).toBeAttached({ timeout: 30_000 });
    const files = await Promise.all([20, 140, 260].map(async (h, i) => ({ name: `big-${i + 1}.png`, mimeType: 'image/png', buffer: await bigPhoto(page, h) })));
    await input.setInputFiles(files);

    const tiles = page.locator('[data-testid="image-uploader-item"]');
    await expect(tiles).toHaveCount(3);
    // Each waiting tile gets its small preview: 240 px wide, a blob URL.
    await expect
      .poll(
        () =>
          // Fix 167: the tile's own picture (the soft cover and the preview
          // kept under it are copies).
          tiles.locator('img.image-uploader__thumb').evaluateAll((imgs) =>
            (imgs as HTMLImageElement[]).filter((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth === 240).length
          ),
        { timeout: 30_000 }
      )
      .toBe(3);
    // Never a full-size picture on a tile.
    const widths = await tiles.locator('img').evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => i.naturalWidth));
    expect(Math.max(...widths)).toBeLessThanOrEqual(240);
    await expect(page.getByTestId('image-uploader-waiting').first()).toBeVisible();
    await tiles.first().scrollIntoViewIfNeeded();
    await noSideScroll(page);
    await page.screenshot({ path: `${SHOTS}/photos-previews-waiting-390-${theme}.png` });

    // Let the uploads finish: the tiles switch to the uploaded copy (no blob URL left).
    release();
    await expect(page.getByTestId('image-uploader-done')).toHaveCount(3, { timeout: 60_000 });
    await expect.poll(() => tiles.locator('img.image-uploader__thumb[src^="blob:"]').count()).toBe(0);
    expect(uploads).toBe(6); // 3 photos, large + card each
    await page.screenshot({ path: `${SHOTS}/photos-uploaded-390-${theme}.png` });
  });
}
