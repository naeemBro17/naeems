import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_PASSWORD } from './helpers/env';
import { passwordSession, select, shopProduct, useSessionInPage, type TestSession } from './helpers/api';
import { signInAsTestCustomer } from './helpers/auth';

// Fix 151: frame captures of the cream light theme and the warm charcoal
// dark theme at 390px, shop and admin. READ-ONLY: pages are only opened;
// no order is placed and nothing is saved. The cart lives only in this test
// browser; the Order Placed page is opened from a made-up checkout state.

const SHOTS = 'reports/fix-151-frames';
const ADDRESS = {
  fullName: 'Ashraful Islam',
  phone: '01712345678',
  division: 'Dhaka',
  district: 'Dhaka',
  thana: 'Gulshan',
  fullAddress: '123 Test Road (e2e)',
};

let admin: TestSession | null = null;

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  if (E2E_ADMIN_EMAIL && E2E_ADMIN_PASSWORD) admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
});

async function prepare(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
}

async function shot(page: Page, name: string, theme: 'light' | 'dark', fullPage = false): Promise<void> {
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${SHOTS}/${name}-390-${theme}.png`, fullPage });
}

function checkoutState(placed: boolean): string {
  const base = { zoneId: 'inside_dhaka', address: ADDRESS, promo: null };
  if (!placed) return JSON.stringify(base);
  return JSON.stringify({
    ...base,
    lastOrder: {
      orderId: '00000000-0000-4000-8000-000000015101',
      orderNumber: 'NM-15101',
      items: [{ product: { id: 'p', name: 'E2E Fix 151 Serum' }, variantId: null, variantLabel: null, variantImage: null, quantity: 1, unitPrice: 950 }],
      zone: { id: 'inside_dhaka', label: 'Inside Dhaka', fee: 70 },
      address: ADDRESS,
      promo: null,
      subtotal: 950,
      discount: 0,
      total: 1020,
      paymentMethod: 'cod',
      bkashTrxId: null,
      placedAt: new Date().toISOString(),
      advanceDiscount: 0,
      advanceRule: null,
      buysLater: false,
      celebrated: true,
    },
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`shop screens (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(240_000);
    const product = await shopProduct();
    await prepare(page, theme);
    await page.addInitScript((id) => {
      window.localStorage.setItem('nph_cart', JSON.stringify([{ productId: id, variantId: null, variantLabel: null, quantity: 1, priceAtAdd: 100 }]));
    }, product.id);

    await page.goto('/');
    await expect(page.getByTestId('home-theme')).toBeVisible({ timeout: 20_000 });
    await shot(page, 'home', theme);
    await shot(page, 'home-full', theme, true);

    const campaign = page.getByTestId('campaign-card').first();
    if (await campaign.isVisible()) {
      await campaign.click();
      await page.waitForLoadState('networkidle');
      await shot(page, 'campaign', theme);
    }

    await page.goto('/shop');
    await page.waitForSelector('.product-card', { timeout: 20_000 });
    await shot(page, 'shop-grid', theme);
    const cardWidth = await page.locator('.product-card').first().evaluate((el) => el.getBoundingClientRect().width);
    expect(cardWidth).toBeGreaterThanOrEqual(150);
    expect(cardWidth).toBeLessThanOrEqual(190);

    await page.goto(`/product/${product.slug}`);
    await expect(page.getByTestId('pdp-buy')).toBeVisible({ timeout: 20_000 });
    await shot(page, 'product', theme);

    await page.goto('/cart');
    await page.waitForLoadState('networkidle');
    await shot(page, 'cart', theme);

    await page.goto('/account');
    await page.waitForLoadState('networkidle');
    await shot(page, 'login', theme);
  });

  test(`signed-in customer screens (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(240_000);
    test.skip(!E2E_EMAIL || !E2E_PASSWORD, 'Needs the customer test account in .env.e2e.');
    const product = await shopProduct();
    await prepare(page, theme);
    await signInAsTestCustomer(page, { walletNoteSeen: true });
    await page.addInitScript((id) => {
      window.localStorage.setItem('nph_cart', JSON.stringify([{ productId: id, variantId: null, variantLabel: null, quantity: 1, priceAtAdd: 100 }]));
    }, product.id);

    await page.goto('/account');
    await page.waitForLoadState('networkidle');
    await shot(page, 'account', theme);

    await page.goto('/wallet');
    await page.waitForLoadState('networkidle');
    await shot(page, 'my-wallet', theme);

    await page.goto('/orders');
    await page.waitForLoadState('networkidle');
    await shot(page, 'my-orders', theme);

    await page.goto('/checkout/delivery');
    await expect(page.getByTestId('delivery-page')).not.toHaveAttribute('data-mode', 'loading', { timeout: 30_000 });
    await shot(page, 'checkout-delivery', theme);

    await page.evaluate((state) => window.sessionStorage.setItem('nph_checkout_state', state), checkoutState(false));
    await page.goto('/checkout/summary');
    await page.waitForLoadState('networkidle');
    await shot(page, 'checkout-payment', theme);
    await shot(page, 'checkout-payment-full', theme, true);

    await page.evaluate((state) => window.sessionStorage.setItem('nph_checkout_state', state), checkoutState(true));
    await page.goto('/checkout/success');
    await expect(page.getByTestId('order-placed')).toBeVisible({ timeout: 20_000 });
    await shot(page, 'order-placed', theme);
  });

  test(`admin screens (390px, ${theme})`, async ({ page }) => {
    test.setTimeout(240_000);
    test.skip(!admin, 'Needs the admin test account in .env.e2e.');
    const session = admin as TestSession;
    await prepare(page, theme);
    await useSessionInPage(page, session);

    const pages: [string, string][] = [
      ['admin-home', '/admin'],
      ['admin-orders', '/admin?tab=orders'],
      ['admin-money', '/admin?tab=money'],
      ['admin-inventory', '/admin?tab=inventory'],
      ['admin-customers', '/admin?tab=customers'],
    ];
    const order = await select<{ order_number: string }[]>(session.accessToken, 'orders?select=order_number&order=created_at.desc&limit=1');
    const orderNumber = order.data?.[0]?.order_number;
    if (orderNumber) pages.splice(2, 0, ['admin-order', `/admin/orders/${encodeURIComponent(orderNumber)}`]);
    const lot = await select<{ id: string }[]>(session.accessToken, 'lots?select=id&order=created_at.desc&limit=1');
    const lotId = lot.data?.[0]?.id;
    if (lotId) pages.push(['admin-lot', `/admin?tab=inventory&inv=lot&lot=${encodeURIComponent(lotId)}`]);

    for (const [name, path] of pages) {
      await page.goto(path);
      await expect(page.locator('.adm').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState('networkidle');
      await shot(page, name, theme);
    }
  });
}
