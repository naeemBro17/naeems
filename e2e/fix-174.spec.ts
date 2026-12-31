// Fix 174: the bell on Home and the settings page. Everything about
// notifications is answered here (nothing is saved in the live database) and
// no real message is ever sent.
import { expect, test, type Page } from './fixtures';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

async function answer(page: Page, notices: unknown[]): Promise<string[]> {
  const calls: string[] = [];
  await page.route(/\/rest\/v1\/rpc\/(push_|my_notices)/, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    calls.push(name);
    const body = name === 'my_notices' ? notices : null;
    return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
  });
  return calls;
}

test.use({ viewport: { width: 390, height: 844 } });

test('the bell: a visitor who never ordered sees an empty list and costs no list call', async ({ page }) => {
  const calls = await answer(page, []);
  await page.goto('/');
  await page.getByTestId('home-bell').click();
  await expect(page.getByTestId('notices')).toContainText('Nothing here yet. Your parcel news will show up here.');
  await expect(page.getByTestId('home-bell-count')).toHaveCount(0);
  expect(calls).not.toContain('my_notices');
});

test('the bell: a guest order brings its news; looking at the list clears the number; the address stays clean', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('nph_guest_claims', JSON.stringify([{ order_id: '10000000-0000-0000-0000-000000000002', token: 'x' }]))
  );
  await answer(page, [
    { id: 'a', kind: 'confirmed', title: 'Your order is confirmed', body: "We're packing it with care.", created_at: new Date(Date.now() - 7_200_000).toISOString(), order_number: 'NM-1', url: '' },
  ]);
  await page.goto('/');
  await expect(page.getByTestId('home-bell-count')).toHaveText('1');
  await page.goto('/?inbox=1&n=0b5a1f0e-1111-4222-8333-444455556666');
  await expect(page.getByTestId('notices')).toContainText('Order NM-1, 2 hours ago');
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByTestId('home-bell-count')).toHaveCount(0);
});

test('settings open without login', async ({ page }) => {
  await answer(page, []);
  await page.goto('/notifications');
  await expect(page.getByTestId('notifications-page')).toBeVisible();
});
