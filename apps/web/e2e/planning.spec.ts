import { expect, test } from '@playwright/test';
test('forecast, save, reload, inspect on mobile and switch themes', async ({ page }) => {
  await page.goto('/planning/forecast');
  const source = page.getByRole('combobox', { name: /Demand/ });
  // Wait for an interactive React control instead of an idle dev server.
  await expect(async () => {
    await source.selectOption('demo');
    await expect(page.getByText(/Synthetic demand · all 32/)).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 120000 });
  await page.getByRole('combobox', { name: /Model/ }).selectOption('SARIMAX');
  await expect(page.getByText(/SARIMAX · .* units expected/)).toBeVisible();
  await page.screenshot({ path: 'test-results/forecast.png' });
  await page.getByRole('button', { name: 'Save forecast and plan' }).click();
  await expect(page.getByText('Scenario saved to history.').first()).toBeVisible();
  await page.reload();
  await expect(
    page
      .locator('summary')
      .filter({ hasText: /Synthetic · SARIMAX/ })
      .first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/planning/stock');
  await expect(page.getByRole('button', { name: 'Use dark theme' })).toBeVisible();
  await page.getByRole('button', { name: /Notifications/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/mobile.png' });
  await expect(page.getByRole('heading', { name: 'Stock gaps today' })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'Review all 32' }).click();
  await page.getByLabel('O+red_cells minimum').fill('23');
  await page.getByText('Save facility minimums').click();
  await expect(page.getByText('Facility minimums saved.')).toBeVisible();
  await page.reload();
  await page.locator('summary').filter({ hasText: 'Review all 32' }).click();
  await expect(page.getByLabel('O+red_cells minimum')).toHaveValue('23');
  expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
    true,
  );
});
