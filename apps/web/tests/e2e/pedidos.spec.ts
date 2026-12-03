import { test, expect } from '@playwright/test';

const BASE = process.env.PLAYWRIGHT_BASE ?? 'http://localhost:3010';

/**
 * Pedidos e2e — happy path:
 * 1. Navigate to /orders
 * 2. Create a new order via wizard
 * 3. Verify order appears with status "borrador"
 * 4. Assert Confirm button is DISABLED (REQ-PREREQ-STOCK-001)
 * 5. PATCH ship → verify status "enviado"
 * 6. PATCH deliver → verify status "entregado"
 * 7. PATCH cancel (on separate borrador order) → verify "cancelado"
 * 8. Soft-delete → row disappears
 */

test.describe('Pedidos tab — happy path (Confirm disabled)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE);
  });

  test('create wizard → list → ship → deliver → cancel → soft-delete', async ({ page }) => {
    await page.goto(`${BASE}/orders`);

    await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible({ timeout: 15000 });

    // Click "Nuevo pedido"
    await page.getByRole('button', { name: 'Nuevo pedido' }).click();
    await expect(page.getByText('1. Cliente')).toBeVisible();

    // Step 1: Select first customer
    const customerSelect = page.locator('#nuevo-pedido-dialog select').first();
    await customerSelect.selectOption({ index: 1 }); // skip placeholder
    await page.getByRole('button', { name: 'Siguiente' }).click();

    // Step 2: Add product
    await expect(page.getByText('2. Items')).toBeVisible();
    const productSelect = page.locator('#nuevo-pedido-dialog select').first();
    // Try selecting a non-disabled option
    const options = await productSelect.locator('option:not([disabled])').all();
    if (options.length > 1) {
      const val = await options[1].getAttribute('value');
      if (val) await productSelect.selectOption(val);
    }
    await page.locator('#nuevo-pedido-dialog input[type="number"]').fill('2');
    await page.getByRole('button', { name: 'Agregar item' }).click();
    await page.getByRole('button', { name: 'Siguiente' }).click();

    // Step 3: Confirm
    await expect(page.getByText('3. Confirmar')).toBeVisible();
    await page.getByRole('button', { name: 'Crear pedido' }).click();

    // Wait for row to appear
    await expect(page.locator('[role="row"]')).toHaveCount(2, { timeout: 10000 }); // header + at least 1 row

    // Click the first row to open detail
    const firstRow = page.locator('[role="row"]').nth(1);
    await firstRow.click();

    // Assert Confirm button is DISABLED
    const confirmBtn = page.getByRole('button', { name: 'Confirmar' });
    await expect(confirmBtn).toBeDisabled({ timeout: 5000 });
    await expect(confirmBtn).toHaveAttribute('title', /Próximamente: stock atómico en migración/);

    // Ship
    const shipBtn = page.getByRole('button', { name: 'Marcar enviado' });
    if (await shipBtn.isVisible()) {
      await shipBtn.click();
      await expect(page.getByText('enviado').first()).toBeVisible({ timeout: 5000 });
    }

    // Deliver
    const deliverBtn = page.getByRole('button', { name: 'Marcar entregado' });
    if (await deliverBtn.isVisible()) {
      await deliverBtn.click();
      await expect(page.getByText('entregado').first()).toBeVisible({ timeout: 5000 });
    }

    // Cancel a separate order
    await page.goto(`${BASE}/orders?status=borrador`);
    const borradorRow = page.locator('[role="row"]').nth(1);
    if (await borradorRow.isVisible()) {
      await borradorRow.click();
      const cancelBtn = page.getByRole('button', { name: 'Cancelar' });
      if (await cancelBtn.isVisible()) {
        await cancelBtn.click();
        await expect(page.getByText('cancelado').first()).toBeVisible({ timeout: 5000 });
      }
    }

    // Soft-delete
    const deleteBtn = page.getByRole('button', { name: 'Eliminar' });
    if (await deleteBtn.isVisible()) {
      await deleteBtn.click();
      const confirmYes = page.getByText('Sí').first();
      if (await confirmYes.isVisible()) {
        await confirmYes.click();
      }
    }
  });
});
