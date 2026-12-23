import { test, expect } from '@playwright/test';
import { USERS, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/** T23: an order in one currency refuses products of another, on screen and on the server. */
test('an order in pesos refuses a product in dollars', async ({ browser }) => {
  const { context, page } = await loginAs(browser, USERS.bravikAdmin);
  try {
    const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente') });
    const dollars = unique('E2E Producto en dolares');
    const pesos = await createRecord(page, 'bravik', 'Product', {
      Name: unique('E2E Producto en pesos'),
      stock: 10,
      priceCents: 150000,
      currency: 'ARS',
    });
    const usd = await createRecord(page, 'bravik', 'Product', {
      Name: dollars,
      stock: 10,
      priceCents: 2000,
      currency: 'USD',
    });
    const order = await createRecord(
      page,
      'bravik',
      'Order',
      { Name: unique('E2E Pedido'), customerId: customer.id },
      { items: [{ productId: pesos.id, qty: 2 }] },
    );
    expect(order.body.totals).toEqual([{ currency: 'ARS', totalCents: 300000 }]);

    await page.goto(tenantUrl('bravik', `/sellium/orders/${order.id}`));
    await page.getByRole('tab', { name: /^Relacionados/ }).click();
    await expect(page.getByRole('group', { name: 'Total del pedido' }).filter({ visible: true })).toContainText(
      '$ 3.000,00',
    );
    await page.getByRole('button', { name: 'Agregar producto a este pedido' }).filter({ visible: true }).click();
    const window = page.getByRole('dialog', { name: 'Agregar producto' });
    await expect(window.getByText('Este pedido es en pesos. Para vender en dólares, hacé otro pedido.')).toBeVisible();
    await window.getByRole('combobox').fill(dollars);
    await expect(page.getByRole('option', { name: new RegExp(dollars) })).toHaveAttribute('aria-disabled', 'true');

    // The server decides: the same line by the API is refused and the order stays as it was.
    const refused = await bff(page, 'bravik', 'POST', `/api/orders/${order.id}/actions/add-item`, {
      productId: usd.id,
      qty: 1,
    });
    expect(refused.status()).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe('ORDER_CURRENCY_MISMATCH');
    const after = await bff(page, 'bravik', 'GET', `/api/objects/Order/records/${order.id}`);
    expect(((await after.json()) as { totals: unknown }).totals).toEqual([{ currency: 'ARS', totalCents: 300000 }]);
  } finally {
    await context.close();
  }
});
