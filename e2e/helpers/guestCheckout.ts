import type { Page } from '@playwright/test';

/**
 * Fix 170: answers the shop's settings with ordering without login switched
 * off ('guest_checkout' = 'off'), so a test of the login-first checkout keeps
 * proving the same thing whether or not migration-103 has been run.
 * Only the settings list is changed; every other read goes through as usual.
 */
export async function mockGuestCheckoutOff(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/app_settings\?/, async (route) => {
    const url = route.request().url();
    if (route.request().method() !== 'GET' || /[?&]key=/.test(url)) return route.fallback();
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (!Array.isArray(body)) return route.fulfill({ response });
    const rows = (body as { key: string; value: string | null }[]).filter((r) => r.key !== 'guest_checkout');
    await route.fulfill({ response, json: [...rows, { key: 'guest_checkout', value: 'off' }] });
  });
}
