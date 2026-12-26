import { test, expect } from '@playwright/test';
import { USERS, activePanel, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/**
 * Customers beyond create/edit (records.spec): inline field edit, the status path, soft delete from
 * the list and the related Pedidos list of a customer. All on bravik (orders licensed there).
 */
test.describe('customers: detail and lifecycle', () => {
  test('edits Notas inline from the detail page and the record keeps it', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customer = await createRecord(page, 'bravik', 'Customer', {
        Name: unique('E2E Cliente nota'),
        notas: 'Nota inicial',
      });
      await page.goto(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();

      const field = page.locator('[data-testid="inline-detail-notas"]:visible');
      await expect(field).toContainText('Nota inicial');
      await page.locator('[data-testid="inline-detail-notas-trigger"]:visible').click();
      const note = unique('Nota editada');
      await field.locator('textarea, input').first().fill(note);
      await field.getByTestId('inline-field-save').click();
      await expect(field).toContainText(note);

      const res = await bff(page, 'bravik', 'GET', `/api/objects/Customer/records/${customer.id}`);
      expect(res.status()).toBe(200);
      expect(((await res.json()) as { data: { notas: string } }).data.notas).toBe(note);
    } finally {
      await context.close();
    }
  });

  test('changes the state to inactivo and back to activo', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customer = await createRecord(page, 'bravik', 'Customer', {
        Name: unique('E2E Cliente estado'),
        status: 'activo',
      });
      await page.goto(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();

      const statusOf = async (): Promise<string> => {
        const res = await bff(page, 'bravik', 'GET', `/api/objects/Customer/records/${customer.id}`);
        return ((await res.json()) as { data: { status: string } }).data.status;
      };

      // Active or not is a label beside the name, changed from «⋮» (sellium-excel T6).
      const header = page.locator('[data-testid="entity-detail-header"]:visible');
      const state = header.getByTestId('record-state');
      await expect(state).toHaveText('Activo');

      const change = async (to: string) => {
        await header.getByRole('button', { name: 'Acciones' }).click();
        await page.getByRole('menuitem', { name: `Cambiar a ${to}` }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Marcar como estado actual' }).click();
        await expect(state).toHaveText(to);
      };

      await change('Inactivo');
      expect(await statusOf()).toBe('inactivo');
      await change('Activo');
      expect(await statusOf()).toBe('activo');
    } finally {
      await context.close();
    }
  });

  test('deletes a customer from the list (soft delete) and restores it from the Papelera', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const name = unique('E2E Cliente baja');
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: name });

      await page.goto(tenantUrl('bravik', '/sellium/customers'));
      const panel = activePanel(page, 'Clientes');
      const row = panel.getByRole('row').filter({ hasText: name });
      await expect(row).toBeVisible();

      await row.getByTestId('entity-actions-trigger').click();
      await page.getByTestId('entity-actions-delete').click();
      await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Eliminar' }).click();
      await expect(row).toHaveCount(0);

      // Soft delete: the detail keeps answering 404 for readers...
      const gone = await bff(page, 'bravik', 'GET', `/api/objects/Customer/records/${customer.id}`);
      expect(gone.status()).toBe(404);

      // ...but the object's Papelera de reciclaje lists it, with Restaurar.
      await panel.getByTestId('recycle-bin-link').click();
      const bin = activePanel(page, 'Clientes');
      const binRow = bin.getByTestId('recycle-bin-row').filter({ hasText: name });
      await expect(binRow).toBeVisible();
      await binRow.getByRole('button', { name: 'Restaurar' }).click();
      await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Restaurar' }).click();
      await expect(binRow).toHaveCount(0);

      // Back in the list, and the detail answers again.
      await page.goto(tenantUrl('bravik', '/sellium/customers'));
      await expect(activePanel(page, 'Clientes').getByRole('row').filter({ hasText: name })).toBeVisible();
      const back = await bff(page, 'bravik', 'GET', `/api/objects/Customer/records/${customer.id}`);
      expect(back.status()).toBe(200);
    } finally {
      await context.close();
    }
  });

  test('the Relacionados tab lists the orders of the customer', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente rel') });
      const product = await createRecord(page, 'bravik', 'Product', {
        Name: unique('E2E Producto rel'),
        stock: 5,
        priceCents: 500,
      });
      const order = await createRecord(
        page,
        'bravik',
        'Order',
        { Name: unique('E2E Pedido rel'), customerId: customer.id },
        { items: [{ productId: product.id, qty: 1 }] },
      );

      await page.goto(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(page.locator('[data-testid="entity-detail-tabs"]:visible')).toBeVisible();
      await page.getByRole('tab', { name: /Relacionados/ }).click();

      const related = page.locator('[data-testid="related-list"]:visible');
      await expect(related).toBeVisible();
      await expect(page.locator('[data-testid="related-list-error"]:visible')).toHaveCount(0);
      // The only row is the order of this customer, linked to its detail page.
      await expect(related.locator(`a[href$="/sellium/orders/${order.id}"]`).first()).toBeVisible();

      // A customer with no orders shows the empty state, never an error.
      const lonely = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente solo') });
      await page.goto(tenantUrl('bravik', `/sellium/customers/${lonely.id}`));
      await page.getByRole('tab', { name: /Relacionados/ }).click();
      await expect(page.locator('[data-testid="related-list-empty"]:visible')).toBeVisible();
      await expect(page.locator('[data-testid="related-list-error"]:visible')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
