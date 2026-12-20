import { expect, test } from '@playwright/test';

test('role login, navigation, consent controls, and AI assistant drawer', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /MediCore Hospital/i })).toBeVisible();

  // Sign in as Hospital Admin using quick role card
  await page.getByRole('button', { name: /Hospital Admin/i }).click();
  await expect(page.getByText(/Welcome, Elena Vance/i)).toBeVisible();

  // Verify Analytics charts render
  await expect(page.getByText(/Clinical Operations Analytics/i)).toBeVisible();

  // Navigate to Governance & Comms tab
  await page.getByRole('button', { name: /Governance & Comms/i }).click();
  await expect(page.getByText(/Append-Only Audit Logs/i)).toBeVisible();

  // Open AI Assistant Drawer & verify prompt action
  await page.getByRole('button', { name: /AI Assistant/i }).click();
  await expect(page.getByText(/AI Operations Assistant/i)).toBeVisible();
  await page.getByRole('button', { name: /Conflict SOP/i }).click();
  await expect(page.getByText(/SOP-APPT-01/i)).toBeVisible({ timeout: 10_000 });
});
