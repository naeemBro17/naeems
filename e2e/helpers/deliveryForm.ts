import type { Page } from '@playwright/test';
import { expect } from '../fixtures';

/**
 * Fix 149: the Delivery page opens on the saved address cards when the
 * shopper has one (a signed-in test customer usually does). Tests that type
 * an address open the first card with Edit (so no new address piles up);
 * a shopper with no saved address already sees the form.
 */
export async function openDeliveryForm(page: Page): Promise<void> {
  const shell = page.getByTestId('delivery-page');
  await expect(shell).not.toHaveAttribute('data-mode', 'loading', { timeout: 30_000 });
  if ((await shell.getAttribute('data-mode')) === 'saved') {
    await page.getByTestId('saved-address').first().getByRole('button', { name: 'Edit' }).click();
  }
  await expect(page.locator('#delivery-name')).toBeVisible();
}
