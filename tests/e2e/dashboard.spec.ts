import { expect, test } from '@playwright/test';

test.describe('Nexus Codex Gateway Dashboard E2E', () => {
  test('renders login or setup screen cleanly on desktop and mobile', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).toContainText(/Nexus Codex Gateway|Initial Gateway Setup/i);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('body')).toBeVisible();
  });
});
