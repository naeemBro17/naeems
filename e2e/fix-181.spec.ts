// Fix 181: writing an own message, and the list of sunscreen lines.
// Every notification call is answered here: nothing is ever sent, saved or
// read on the live shop.
import { expect, test } from './fixtures';
import { passwordSession, useSessionInPage } from './helpers/api';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './helpers/env';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

const LINES = [
  { id: 'l1', sort: 1, title: 'Are you home? UVB: absent.', body: 'UVA: present, please!' },
  { id: 'l2', sort: 2, title: 'UVB burns. UVA ages.', body: 'One sunscreen for both.' },
];

test('Admin writes a message: the preview, the question, one call, back to the list', async ({ page }) => {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  await page.route('**/rest/v1/rpc/admin_push_*', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: CORS });
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    calls.push({ name, body: (route.request().postDataJSON() ?? {}) as Record<string, unknown> });
    const answers: Record<string, unknown> = {
      admin_push_overview: { ready: true, phones: 64, offer_phones: 41, sent_week: 3, kinds: {} },
      admin_push_own: { can_get: 41, daily: { on: true, minute: 540, last_sort: 1, sent_today: false, people: 2 }, lines: LINES, messages: [] },
      admin_push_message_save: { state: 'sent', reached: 41 },
    };
    return route.fulfill({ headers: CORS, json: answers[name] ?? true });
  });
  const admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=notifications');
  await page.getByTestId('push-new').click();
  await page.getByTestId('own-title').fill('Sunscreen week');
  await page.getByTestId('own-body').fill('Come and see.');
  await expect(page.getByTestId('push-preview')).toContainText('Sunscreen week');
  await page.getByTestId('own-send').click();
  await expect(page.getByRole('dialog')).toContainText('Send to 41 phones now?');
  expect(calls.filter((c) => c.name === 'admin_push_message_save')).toHaveLength(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('push-new')).toBeVisible();
  const saved = calls.filter((c) => c.name === 'admin_push_message_save');
  expect(saved).toHaveLength(1);
  expect(saved[0].body).toMatchObject({ p_title: 'Sunscreen week', p_url: '/shop', p_send_at: null });

  await page.getByTestId('push-open-sunscreen').click();
  await expect(page.getByTestId('daily-line')).toHaveCount(2);
  await expect(page.getByTestId('push-preview')).toContainText('UVB burns. UVA ages.');
  await page.goBack();
  await expect(page.getByTestId('push-new')).toBeVisible();
});
