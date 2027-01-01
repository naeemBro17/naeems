// Fix 175: the invitation inside Messenger. The offer is answered here, so
// nothing is saved in the live database and nothing real is ordered.
import { expect, test, type Page } from './fixtures';

const MESSENGER =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/T; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.6613.127 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/468.0.0.40.110;]';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

async function answerOffer(page: Page, offer: unknown): Promise<void> {
  await page.route(/\/rest\/v1\/rpc\/first_order_offer/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(offer) })
  );
}

test.use({ viewport: { width: 390, height: 844 }, userAgent: MESSENGER, serviceWorkers: 'block' });

test('once a day by itself; the first tap outside keeps it, the second closes it', async ({ page }) => {
  await answerOffer(page, { amount: 50, min: 1500, days: 7 });
  await page.goto('/');
  const invite = page.getByTestId('inapp-invite');
  await expect(invite).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('inapp-amount')).toContainText('৳50 ছাড়');
  await expect(invite).toContainText('৳1,500 বা বেশি অর্ডারে');
  await expect(page.getByTestId('inapp-order-here')).toHaveCount(0);
  await page.mouse.click(195, 8);
  await expect(invite).toBeVisible();
  await page.mouse.click(195, 8);
  await expect(invite).toHaveCount(0);
  await page.reload();
  await page.waitForTimeout(3000);
  await expect(invite).toHaveCount(0);
});

test('no money is promised while the offer is off (a campaign, or switched off)', async ({ page }) => {
  await answerOffer(page, null);
  await page.goto('/');
  await expect(page.getByTestId('inapp-invite')).toContainText('Chrome-এ শপিং করুন', { timeout: 30_000 });
  await expect(page.getByTestId('inapp-amount')).toHaveCount(0);
});

test('Chrome does not open: the steps, and a button for any other browser', async ({ page }) => {
  await answerOffer(page, null);
  await page.goto('/');
  await page.getByTestId('inapp-open-invite').click({ timeout: 30_000 });
  await expect(page.getByTestId('inapp-steps')).toContainText('Open in browser', { timeout: 10_000 });
  await expect(page.getByTestId('inapp-any-browser')).toBeVisible();
});
