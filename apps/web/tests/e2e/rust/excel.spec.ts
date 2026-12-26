import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { USERS, loginAs, tenantUrl } from './support';

/** Sellium and Excel (sellium-excel S1-S5): bring products in, export the list, take the load back. */
test.describe('excel', () => {
  const products = (page: Page) => page.getByTestId('entity-list').filter({ visible: true });

  test('brings a CSV in (columns, review, confirm), exports the list and undoes the load', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const run = randomUUID().slice(0, 8);
      const csv = ['Artículo;Cod.;Precio lista;Existencia', `Taladro ${run};E2E-${run}-1;1.234,56;3`, `Amoladora ${run};E2E-${run}-2;500,00;0`].join('\r\n');

      await page.goto(tenantUrl('bravik', '/sellium/products/import'));
      await page.getByLabel('Elegir archivo').setInputFiles({ name: 'precios.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
      await expect(page.getByRole('heading', { name: 'Decinos qué es cada columna' })).toBeVisible();
      await expect(page.getByLabel('En Sellium, «Cod.»')).toHaveValue('sku');
      await page.getByRole('button', { name: 'Revisar 2 filas' }).click();
      await expect(page.getByText('Todavía no se guardó nada.')).toBeVisible();
      await page.getByRole('button', { name: 'Traer 2 productos' }).click();
      await expect(page.getByRole('heading', { name: 'Listo: se trajeron 2 productos' })).toBeVisible();
      const load = page.url();

      await page.goto(tenantUrl('bravik', `/sellium/products?q=${run}`));
      await expect(products(page).getByRole('link', { name: `Taladro ${run}` })).toBeVisible();
      await page.getByRole('button', { name: 'Exportar' }).click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('menuitem', { name: /CSV/ }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/^productos-.*\.csv$/);
      const file = await readFile(await download.path(), 'utf8');
      // The header and the two rows of the search, never only what a page holds.
      expect(file.trim().split(/\r?\n/)).toHaveLength(3);
      expect(file).toContain(`E2E-${run}-1`);
      expect(file).toContain('1234,56');

      await page.goto(load);
      await page.getByRole('button', { name: 'Deshacer la carga' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Deshacer' }).click();
      await expect(page.getByRole('heading', { name: 'Deshicimos la carga' })).toBeVisible();

      await page.goto(tenantUrl('bravik', `/sellium/products?q=${run}`));
      await expect(products(page).getByTestId('entity-list-empty')).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
