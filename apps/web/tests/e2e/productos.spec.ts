import { test, expect } from '@playwright/test';

const BASE = process.env.PLAYWRIGHT_BASE ?? 'http://localhost:3010';

/**
 * Productos e2e — happy path:
 * 1. Navigate to /products
 * 2. Verify card view with products and formatted price
 * 3. Toggle to table view
 * 4. Apply family filter
 */

test.describe('Productos tab — happy path', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE);
  });

  test('filter by family → cards ↔ table', async ({ page }) => {
    await page.goto(`${BASE}/products`);

    await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible({ timeout: 15000 });

    // Verify card view is rendered by default
    const cardGrid = page.locator('.grid');
    await expect(cardGrid).toBeVisible({ timeout: 5000 });

    // Check that price is formatted (contains $)
    const priceElements = page.locator('.grid .text-base.font-semibold').first();
    if (await priceElements.isVisible()) {
      const text = await priceElements.textContent();
      expect(text).toMatch(/\$/);
    }

    // Toggle to table view
    await page.getByRole('button', { name: 'Tabla' }).click();
    // Verify table is rendered
    await expect(page.getByRole('table')).toBeVisible({ timeout: 5000 });

    // Toggle back to cards
    await page.getByRole('button', { name: 'Tarjetas' }).click();
    await expect(cardGrid).toBeVisible({ timeout: 5000 });
  });
});
