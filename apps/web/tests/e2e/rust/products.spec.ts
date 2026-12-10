import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { USERS, activePanel, createRecord, loginAs, tenantUrl, unique } from './support';

/** Productos (bravik-tool admin): how the catalog renders money and how it filters by Categoría. */
test.describe('products', () => {
  test('lists a product with its price formatted as money (cents -> 1.234,56)', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const name = unique('E2E Producto precio');
      await createRecord(page, 'bravik-tool', 'Product', { Name: name, priceCents: 123456, stock: 3 });

      await page.goto(tenantUrl('bravik-tool', '/sellium/products'));
      await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
      const row = activePanel(page, 'Productos').getByRole('row').filter({ hasText: name });
      await expect(row).toBeVisible();
      await expect(row).toContainText('1.234,56');
    } finally {
      await context.close();
    }
  });

  // Regression: a reference field with lookup options filters through a select of names.
  test('filters products by Categoría from the filter panel', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const t = randomUUID().slice(0, 8);
      const catA = await createRecord(page, 'bravik-tool', 'Category', {
        Name: `E2E Categoria A ${t}`,
        slug: `cat-a-${t}`,
      });
      const catB = await createRecord(page, 'bravik-tool', 'Category', {
        Name: `E2E Categoria B ${t}`,
        slug: `cat-b-${t}`,
      });
      const inA = `E2E Producto en A ${t}`;
      const inB = `E2E Producto en B ${t}`;
      await createRecord(page, 'bravik-tool', 'Product', { Name: inA, familyId: catA.id });
      await createRecord(page, 'bravik-tool', 'Product', { Name: inB, familyId: catB.id });

      await page.goto(tenantUrl('bravik-tool', '/sellium/products'));
      const panel = activePanel(page, 'Productos');
      await expect(panel.getByText(inA)).toBeVisible();
      await expect(panel.getByText(inB)).toBeVisible();

      await panel.getByTestId('filter-panel-trigger').click();
      await expect(page.getByTestId('filter-panel')).toBeVisible();
      await page.getByTestId('filter-panel-add').click();
      await page.getByLabel(/^Campo de la condición/).selectOption('familyId');
      await page.getByLabel(/^Valor de Categoría/).selectOption({ label: `E2E Categoria A ${t}` });
      await page.getByTestId('filter-panel-apply').click();

      await page.waitForURL(/familyId/);
      expect(decodeURIComponent(page.url())).toContain(`filter[familyId]=${catA.id}`);
      await expect(panel.getByText(inA)).toBeVisible();
      await expect(panel.getByText(inB)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
