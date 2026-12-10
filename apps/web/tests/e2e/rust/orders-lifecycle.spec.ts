import { test, expect, type Page } from '@playwright/test';
import { USERS, activePanel, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/**
 * Order lifecycle beyond `orders.spec` (create via BFF + confirm + stock refusal): the create form
 * with several product lines, and every status action of the Rust state machine from the detail
 * page (confirm -> ship -> deliver, cancel from draft, rollback). Module sellium-orders is licensed
 * in bravik-tool only.
 */

const action = (page: Page, name: string) => page.locator(`[data-testid="order-action-${name}"]:visible`);

async function orderStatus(page: Page, id: string): Promise<string> {
  const res = await bff(page, 'bravik-tool', 'GET', `/api/objects/Order/records/${id}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { status: string } }).data.status;
}

async function draftOrder(page: Page): Promise<{ id: string }> {
  const customer = await createRecord(page, 'bravik-tool', 'Customer', { Name: unique('E2E Cliente') });
  const product = await createRecord(page, 'bravik-tool', 'Product', {
    Name: unique('E2E Producto'),
    stock: 10,
    priceCents: 100,
  });
  return createRecord(
    page,
    'bravik-tool',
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
      await createRecord(page, 'bravik-tool', 'Customer', { Name: customerName });
      await createRecord(page, 'bravik-tool', 'Product', { Name: productA, stock: 10, priceCents: 1250 });
      await createRecord(page, 'bravik-tool', 'Product', { Name: productB, stock: 5, priceCents: 300 });

      // The lookups load when the form opens, so the records above exist before it does.
      await page.goto(tenantUrl('bravik-tool', '/sellium/orders'));
      await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible();
      await page.locator('[data-testid="create-entity-button"]:visible').click();
      const dialog = page.getByRole('dialog', { name: /Crear/ });
      await expect(dialog).toBeVisible();

      const nameInput = dialog.locator('#field-Name');
      if ((await nameInput.count()) > 0) await nameInput.fill(unique('E2E Pedido form'));

      // The customer combobox is the only one outside the line editor.
      await dialog.locator('input[role="combobox"]:not([data-testid="order-line-row-0"] *)').fill(customerName);
      await page.getByRole('option', { name: customerName }).click();

      const line0 = dialog.getByTestId('order-line-row-0');
      await line0.locator('input[role="combobox"]').fill(productA);
      await page.getByRole('option', { name: productA }).click();
      await line0.locator('input[type="number"]').fill('2');
      await line0.locator('input[type="number"]').press('Enter');

      await dialog.getByTestId('order-line-add').click();
      const line1 = dialog.getByTestId('order-line-row-1');
      await line1.locator('input[role="combobox"]').fill(productB);
      await page.getByRole('option', { name: productB }).click();
      await line1.locator('input[type="number"]').fill('3');
      await line1.locator('input[type="number"]').press('Enter');

      await dialog.getByTestId('entity-form-submit').click();
      await expect(dialog).toBeHidden();

      // The new order shows up in the list under its customer; open it.
      const row = activePanel(page, 'Pedidos').getByRole('row').filter({ hasText: customerName });
      await expect(row).toBeVisible();
      await row.getByRole('link').first().click();
      await page.waitForURL(/\/sellium\/orders\/[0-9a-f-]{36}$/);
      const id = page.url().split('/').pop() as string;

      const res = await bff(page, 'bravik-tool', 'GET', `/api/objects/Order/records/${id}`);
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
      await page.goto(tenantUrl('bravik-tool', `/sellium/orders/${order.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();

      await action(page, 'cancel').click();
      await expect(page.getByText('Cancelado — sin pasos siguientes.')).toBeVisible();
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
      await page.goto(tenantUrl('bravik-tool', `/sellium/orders/${order.id}`));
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
