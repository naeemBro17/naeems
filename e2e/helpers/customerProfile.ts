import { expect, type Page } from '@playwright/test';

/** Fix 74.3: open a MONEY / MORE row on the customer profile. */
export async function openProfileRow(page: Page, row: 'previous' | 'wallet' | 'kaarbar'): Promise<void> {
  const button = page.getByTestId(`customer-row-${row}`);
  await expect(button).toBeVisible({ timeout: 30_000 });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}
