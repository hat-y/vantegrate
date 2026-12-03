// @ts-check
import { test, expect } from '@playwright/test';

/**
 * Relacionados — Customer detail related lists (platform EntityDetailTabs).
 *
 * Asserts the Pedidos related list loads without a loadError after the
 * sparse-column / filter harden (empty is OK; error is not).
 */
test.describe('Relacionados — Customer → Pedidos', () => {
  test('Customer detail Relacionados shows Pedidos empty or rows, never loadError', async ({
    page,
  }) => {
    await page.goto('/sellium/customers');
    await expect(
      page.locator(
        '[data-testid="entity-list-table"], [data-testid="entity-list-empty"]',
      ),
    ).toBeVisible({ timeout: 15000 });

    const firstRowLink = page
      .locator('[data-testid="entity-list-table"] a')
      .first();
    if (!(await firstRowLink.isVisible())) {
      test.skip(true, 'No customer records seeded for Relacionados e2e');
      return;
    }

    await firstRowLink.click();
    await expect(
      page.locator('[data-testid="entity-detail-tabs"]'),
    ).toBeVisible({ timeout: 15000 });

    await page.getByRole('tab', { name: /Relacionados/i }).click();
    await expect(page.locator('[data-testid="related-list"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="related-list-error"]')).toHaveCount(
      0,
    );
    await expect(
      page.locator(
        '[data-testid="related-list-empty"], [data-testid="related-list"] table',
      ),
    ).toBeVisible();
  });
});
