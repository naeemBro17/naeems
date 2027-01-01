// Fix 176: Home card → profile → the Orb's questions → WhatsApp. The
// questions are answered from the test itself; nothing is saved, sent or
// opened outside.
import { expect, test, type Page } from './fixtures';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

const FORM = {
  whatsapp: '01822222222',
  opening: 'আসসালামু আলাইকুম।',
  closing: 'সাথে আমার ছবি দিচ্ছি।',
  questions: [
    {
      id: 'problem',
      text: 'স্কিনে কী কী সমস্যা?',
      many: true,
      allow_text: true,
      sentence: 'সমস্যা হলো {answer}।',
      options: [
        { id: 'p1', label: 'ব্রণ' },
        { id: 'p2', label: 'মেছতা' },
      ],
    },
    {
      id: 'budget',
      text: 'বাজেট কত?',
      sentence: 'বাজেট {answer}।',
      gate_title: 'এই বাজেটে হয় না',
      gate_text: 'অন্তত ৳2,500 লাগে।',
      gate_yes: 'পারব',
      gate_no: 'পারছি না',
      options: [
        { id: 'b1', label: 'কম', stop: true, say: '৳2,500 খরচ করতে রাজি।' },
        { id: 'b2', label: 'বেশি' },
      ],
    },
  ],
};

async function withForm(page: Page): Promise<void> {
  await page.route(/\/rest\/v1\/app_settings/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify([
        { key: 'expert_name', value: 'Naeem Muhammad' },
        { key: 'booking_form', value: JSON.stringify(FORM) },
      ]),
    })
  );
}

test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
test.setTimeout(120_000);

test('the profile opens the Orb; a stop explains, yes goes on, the message is right', async ({ page }) => {
  await withForm(page);
  await page.goto('/contact');
  const book = page.getByRole('link', { name: 'Book Appointment' });
  await expect(book).toHaveAttribute('href', '/book');
  await book.click();
  await expect(page).toHaveURL('/book');
  await expect(page.getByText('প্রশ্নগুলো গুছিয়ে নিই')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'স্কিনে কী কী সমস্যা?' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.orb-flight')).toHaveCount(0);

  const next = page.getByRole('button', { name: 'পরের প্রশ্ন' });
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: 'ব্রণ', exact: true }).click();
  await page.getByRole('button', { name: 'মেছতা' }).click();
  await next.click();

  await page.getByRole('button', { name: 'কম', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'এই বাজেটে হয় না' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'পারব' }).click();

  const send = page.getByRole('link', { name: 'কপি করে WhatsApp খুলুন' });
  await expect(send).toBeVisible({ timeout: 30_000 });
  const href = decodeURIComponent((await send.getAttribute('href')) ?? '');
  expect(href).toBe(
    'https://wa.me/8801822222222?text=আসসালামু আলাইকুম। সমস্যা হলো ব্রণ আর মেছতা। ৳2,500 খরচ করতে রাজি। সাথে আমার ছবি দিচ্ছি।'
  );
});

test('no at a stop says goodbye with a way to the shop and a way back', async ({ page }) => {
  await withForm(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/book');
  await page.getByRole('button', { name: 'ব্রণ', exact: true }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'পরের প্রশ্ন' }).click();
  await page.getByRole('button', { name: 'কম', exact: true }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'পারছি না' }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'শপ ঘুরে দেখুন' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'মত বদলেছি, ফিরে যাই' }).click();
  await expect(page.getByRole('heading', { name: 'এই বাজেটে হয় না' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'পিছনে' }).click();
  await expect(page.getByRole('heading', { name: 'বাজেট কত?' })).toBeVisible({ timeout: 15_000 });
});

test('Home: the whole card opens the profile, no booking there', async ({ page }) => {
  await page.goto('/');
  const card = page.getByTestId('home-expert');
  await expect(card).toContainText('Who is behind', { timeout: 30_000 });
  await expect(card.getByRole('button')).toHaveCount(0);
  await card.click();
  await expect(page).toHaveURL('/contact');
  await expect(page.getByRole('link', { name: 'Book Appointment' })).toBeVisible({ timeout: 15_000 });
});
