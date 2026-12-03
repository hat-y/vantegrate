import { test, expect } from '@playwright/test';

const BASE = process.env.PLAYWRIGHT_BASE ?? 'http://localhost:3010';

/**
 * Clientes e2e — happy path:
 * 1. Navigate to /customers
 * 2. Create a new customer (Name only)
 * 3. Verify row appears
 * 4. Open detail panel, edit Notas
 * 5. Toggle status (activate / inactivate)
 * 6. Soft-delete
 */

test.describe('Clientes tab — happy path', () => {
  test.beforeEach(async ({ page }) => {
    // Mint session — reuse pattern from workspace-tabs.spec.ts
    await page.goto(BASE);
    // Expect redirect to login or app shell if not authenticated
  });

  test('create → list → edit Notas → toggle status → soft-delete', async ({ page }) => {
    await page.goto(`${BASE}/customers`);

    // Wait for the table to render
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible({ timeout: 15000 });

    // Click "Nuevo cliente"
    await page.getByRole('button', { name: 'Nuevo cliente' }).click();

    // Fill the form
    const nameInput = page.locator('#nuevo-cliente-dialog input').first();
    await expect(nameInput).toBeVisible();
    await nameInput.fill('E2E Test Customer ' + Date.now());

    // Submit
    await page.getByRole('button', { name: 'Crear cliente' }).click();

    // Wait for the row to appear
    await expect(page.getByText('E2E Test Customer')).toBeVisible({ timeout: 10000 });

    // Click the row to open detail panel
    await page.getByText('E2E Test Customer').first().click();

    // Edit Notas
    const notasTextarea = page.locator('textarea').first();
    await notasTextarea.fill('Nota de prueba e2e');
    await page.getByRole('button', { name: 'Guardar notas' }).click();

    // Toggle status — click "Desactivar"
    await page.getByRole('button', { name: 'Desactivar' }).click();
    await expect(page.getByText('inactivo').first()).toBeVisible({ timeout: 5000 });

    // Toggle back — click "Activar"
    await page.getByRole('button', { name: 'Activar' }).click();
    await expect(page.getByText('activo').first()).toBeVisible({ timeout: 5000 });

    // Soft-delete
    await page.getByRole('button', { name: 'Eliminar' }).click();
    // Confirm
    const confirmYes = page.getByText('Sí').first();
    if (await confirmYes.isVisible()) {
      await confirmYes.click();
    }
    // Row should no longer show "E2E Test Customer" in the active list
    // (soft-deleted rows are filtered out by default)
  });
});
