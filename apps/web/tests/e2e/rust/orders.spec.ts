import { test, expect } from '@playwright/test';
import { USERS, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/**
 * Orders (module sellium-orders, licensed only in bravik): an order with lines is created
 * through the BFF (the form's own wire), then confirmed from the detail page with the status
 * button; the Rust state machine and stock ledger answer.
 */
test.describe('orders', () => {
  test('creates an order with lines and confirms it with the status button', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente') });
      const p1 = await createRecord(page, 'bravik', 'Product', {
        Name: unique('E2E Producto A'),
        stock: 10,
        priceCents: 1250,
      });
      const p2 = await createRecord(page, 'bravik', 'Product', {
        Name: unique('E2E Producto B'),
        stock: 5,
        priceCents: 300,
      });

      const created = await createRecord(
        page,
        'bravik',
        'Order',
        { Name: unique('E2E Pedido'), customerId: customer.id },
        {
          items: [
            { productId: p1.id, qty: 2 },
            { productId: p2.id, qty: 3 },
          ],
        },
      );
      const orderId = created.id;
      const items = created.body.items as Array<{ productId: string; qty: number; lineTotalCents: number }>;
      expect(items).toHaveLength(2);
      expect(items.map((i) => i.lineTotalCents)).toEqual([2500, 900]);
      expect(created.body.totalCents).toBe(3400);
      expect((created.body.data as { status: string }).status).toBe('borrador');

      await page.goto(tenantUrl('bravik', `/sellium/orders/${orderId}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();
      const actions = page.locator('[data-testid="order-status-actions"]:visible');
      await expect(actions).toBeVisible();
      await expect(page.locator('[data-testid="order-action-ship"]:visible')).toHaveCount(0); // a draft cannot ship yet

      await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
      // After confirming, the next transitions appear and `Confirmar` is gone.
      await expect(page.locator('[data-testid="order-action-ship"]:visible')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Confirmar', exact: true })).toHaveCount(0);

      const res = await bff(page, 'bravik', 'GET', `/api/objects/Order/records/${orderId}`);
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { data: { status: string }; totalCents: number };
      expect(body.data.status).toBe('confirmado');
      expect(body.totalCents).toBe(3400);
    } finally {
      await context.close();
    }
  });

  test('confirming with too little stock is refused and the order stays a draft', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente') });
      const product = await createRecord(page, 'bravik', 'Product', {
        Name: unique('E2E Producto escaso'),
        stock: 1,
        priceCents: 100,
      });
      const order = await createRecord(
        page,
        'bravik',
        'Order',
        { Name: unique('E2E Pedido'), customerId: customer.id },
        { items: [{ productId: product.id, qty: 5 }] },
      );

      // Visited tabs stay mounted (hidden): act only on what is visible.
      await page.goto(tenantUrl('bravik', `/sellium/orders/${order.id}`));
      // The page says what is short and does not let it be confirmed.
      const confirm = page.getByRole('button', { name: 'Confirmar', exact: true });
      await expect(page.getByText('Falta stock para confirmar').filter({ visible: true })).toBeVisible();
      await expect(page.getByText('pediste 5 y hay 1').filter({ visible: true })).toBeVisible();
      await expect(confirm).toBeDisabled();

      // And the server refuses it too, whatever the page offers.
      const refused = await bff(page, 'bravik', 'POST', `/api/orders/${order.id}/actions/confirm`);
      expect(refused.status()).toBe(409);
      expect(((await refused.json()) as { code: string }).code).toBe('STOCK_INSUFFICIENT');

      const res = await bff(page, 'bravik', 'GET', `/api/objects/Order/records/${order.id}`);
      expect(((await res.json()) as { data: { status: string } }).data.status).toBe('borrador');
    } finally {
      await context.close();
    }
  });
});
