import { test, expect, type Page } from '@playwright/test';
import { USERS, activePanel, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/**
 * Order lifecycle beyond `orders.spec` (create via BFF + confirm + stock refusal): the create form
 * with several product lines, and every status action of the Rust state machine from the detail
 * page (confirm -> ship -> deliver, cancel from draft, rollback). Module sellium-orders is licensed
 * in bravik only.
 */

const action = (page: Page, name: string) => page.locator(`[data-testid="order-action-${name}"]:visible`);

async function orderStatus(page: Page, id: string): Promise<string> {
  const res = await bff(page, 'bravik', 'GET', `/api/objects/Order/records/${id}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { status: string } }).data.status;
}

async function draftOrder(page: Page): Promise<{ id: string }> {
  const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente') });
  const product = await createRecord(page, 'bravik', 'Product', {
    Name: unique('E2E Producto'),
    stock: 10,
    priceCents: 100,
  });
  return createRecord(
    page,
    'bravik',
    'Order',
    { Name: unique('E2E Pedido'), customerId: customer.id },
    { items: [{ productId: product.id, qty: 1 }] },
  );
}

test.describe('orders: form and status actions', () => {
  // Regression: the Order form posts `items` (lines) which must not be FLS-checked as a field.
  test('creates an order from the form with two product lines, then walks it to entregado', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customerName = unique('E2E Cliente form');
      const productA = unique('E2E Producto form A');
      const productB = unique('E2E Producto form B');
      await createRecord(page, 'bravik', 'Customer', { Name: customerName });
      await createRecord(page, 'bravik', 'Product', { Name: productA, stock: 10, priceCents: 1250 });
      await createRecord(page, 'bravik', 'Product', { Name: productB, stock: 5, priceCents: 300 });

      // The lookups load when the form opens, so the records above exist before it does.
      await page.goto(tenantUrl('bravik', '/sellium/orders'));
      await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible();
      await page.locator('[data-testid="create-entity-button"]:visible').click();
      const dialog = page.getByRole('dialog', { name: 'Nuevo pedido' });
      await expect(dialog).toBeVisible();

      await dialog.getByRole('combobox', { name: /^Cliente/ }).fill(customerName);
      await page.getByRole('option', { name: customerName }).click();

      // One box adds the products; each line then says its own quantity and subtotal.
      const add = dialog.getByRole('combobox', { name: 'Agregar un producto' });
      for (const [product, qty] of [
        [productA, '2'],
        [productB, '3'],
      ]) {
        await add.fill(product);
        await page.getByRole('option', { name: new RegExp(product) }).click();
        const quantity = dialog.getByRole('textbox', { name: `Cantidad de ${product}` });
        await quantity.fill(qty);
        await quantity.blur();
      }
      await expect(dialog.getByTestId('order-line-row-1')).toBeVisible();
      await expect(dialog.getByTestId('order-lines-total')).toHaveText('$ 34,00');

      await dialog.getByTestId('entity-form-submit').click();
      await expect(dialog).toBeHidden();

      // The new order shows up in the list under its customer; open it.
      const row = activePanel(page, 'Pedidos').getByRole('row').filter({ hasText: customerName });
      await expect(row).toBeVisible();
      await row.getByRole('link').first().click();
      await page.waitForURL(/\/sellium\/orders\/[0-9a-f-]{36}$/);
      const id = page.url().split('/').pop() as string;

      const res = await bff(page, 'bravik', 'GET', `/api/objects/Order/records/${id}`);
      expect(res.status()).toBe(200);
      const order = (await res.json()) as {
        data: { status: string };
        items: Array<{ qty: number; lineTotalCents: number }>;
        totalCents: number;
      };
      expect(order.data.status).toBe('borrador');
      expect(order.items.map((i) => [i.qty, i.lineTotalCents]).sort()).toEqual([
        [2, 2500],
        [3, 900],
      ]);
      expect(order.totalCents).toBe(3400);

      // Draft -> confirmado -> enviado -> entregado; each step shows only the next actions.
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();
      await expect(page.getByRole('tab', { name: /Relacionados/ })).toBeVisible();
      await expect(action(page, 'ship')).toHaveCount(0);
      await action(page, 'confirm').click();
      await expect(action(page, 'ship')).toBeVisible();
      await expect(action(page, 'confirm')).toHaveCount(0);
      await action(page, 'ship').click();
      await expect(action(page, 'deliver')).toBeVisible();
      await expect(action(page, 'ship')).toHaveCount(0);
      await action(page, 'deliver').click();

      // entregado is terminal: no action is left.
      await expect(page.locator('[data-testid="order-status-actions"]:visible')).toHaveCount(0);
      expect(await orderStatus(page, id)).toBe('entregado');
    } finally {
      await context.close();
    }
  });

  test('cancels a draft order: terminal, with no steps left', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const order = await draftOrder(page);
      await page.goto(tenantUrl('bravik', `/sellium/orders/${order.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();

      await action(page, 'cancel').click();
      // It asks first, and nothing changes until it is answered.
      const question = page.getByRole('dialog', { name: /^¿Cancelar ORD-/ });
      await expect(question).toBeVisible();
      expect(await orderStatus(page, order.id)).toBe('borrador');
      await question.getByRole('button', { name: 'Cancelar pedido' }).click();
      await expect(page.getByText('Cancelado — sin pasos siguientes').filter({ visible: true })).toBeVisible();
      await expect(page.locator('[data-testid="order-status-actions"]:visible')).toHaveCount(0);
      expect(await orderStatus(page, order.id)).toBe('cancelado');
    } finally {
      await context.close();
    }
  });

  test('a confirmed order can go back to borrador (rollback, needs modify_all)', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const order = await draftOrder(page);
      await page.goto(tenantUrl('bravik', `/sellium/orders/${order.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();

      await action(page, 'confirm').click();
      await expect(action(page, 'rollback')).toBeVisible();
      await action(page, 'rollback').click();
      await expect(action(page, 'confirm')).toBeVisible();
      await expect(action(page, 'rollback')).toHaveCount(0);
      expect(await orderStatus(page, order.id)).toBe('borrador');
    } finally {
      await context.close();
    }
  });
});
