import { expect, test } from '@playwright/test';

test('dashboard keeps controls reachable from a narrow phone through desktop', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  await expect(page.locator('main[data-interactive]')).toBeVisible();
  const shortcuts = page.getByRole('navigation', { name: 'Quick access' });
  const scanner = page.locator('[data-scan-fab]');
  await expect(shortcuts).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Donate blood, save a life' })).toBeVisible();
  await expect(page.locator('[data-particles] canvas')).toBeVisible();
  await expect(page.locator('.cell-dial')).toHaveCount(0);
  await expect(page.locator('.stock-summary .cell-model')).toBeVisible();
  await scanner.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const panels = page.locator('main .surface');
  await expect(panels.first()).toBeVisible();
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1024, 768],
    [1366, 768],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('[data-particles]')).toBeVisible();
    await expect(page.locator('.stock-summary .cell-model')).toBeVisible();
    if (height === 390) {
      await scanner.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect
        .poll(() => dialog.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(height);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
    await expect
      .poll(() =>
        panels.evaluateAll((items) =>
          items.every((item) => {
            const rect = item.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth;
          }),
        ),
      )
      .toBe(true);
  }
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Units by week of expiry' })).toBeVisible();
  await shortcuts.getByRole('link', { name: 'Lab' }).click();
  await expect(page).toHaveURL(/\/lab$/);
  await expect(shortcuts.getByRole('link', { name: 'Lab' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(shortcuts).toBeHidden();
  await scanner.click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
