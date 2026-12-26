import { test, expect, type Page } from '@playwright/test';
import { hasMailbox, tokenOf, waitForMail } from './mailbox';
import { USERS, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/**
 * S17: object screens ask for reading the object, not the app. A person with orders:read and
 * customers:read and no Sellium app opens an order by URL and its customer from the field; without
 * customers:read the field is not a link and says why.
 */
const PASSWORD = 'Nueva-clave-e2e-segura-1';
const READ = [
  'orders:read',
  'orders:view_all',
  'orders.customerId:read',
];
const CUSTOMERS = ['customers:read', 'customers:view_all'];

test.describe('links between records of an app the person does not have', () => {
  test.skip(!hasMailbox(), 'needs the SMTP sink of scripts/e2e/run-e2e.sh');

  test('the customer of an order is a link only with customers:read', async ({ browser }) => {
    const admin = await loginAs(browser, USERS.bravikAdmin);
    const stamp = Date.now().toString(36);
    const email = `e2e-enlaces-${stamp}@bravik.example.test`;
    const setKey = `e2e_enlaces_${stamp}`;
    let userId: string | undefined;
    try {
      const { page } = admin;
      const customerName = unique('E2E Cliente enlazado');
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: customerName });
      const product = await createRecord(page, 'bravik', 'Product', {
        Name: unique('E2E Producto'),
        stock: 5,
        priceCents: 100,
      });
      const order = await createRecord(
        page,
        'bravik',
        'Order',
        { Name: unique('E2E Pedido'), customerId: customer.id },
        { items: [{ productId: product.id, qty: 1 }] },
      );

      const set = await bff(page, 'bravik', 'POST', '/api/setup/permission-sets', {
        key: setKey,
        label: unique('E2E Enlaces'),
        grants: [...READ, ...CUSTOMERS],
      });
      expect(set.status(), await set.text()).toBe(201);
      const invited = await bff(page, 'bravik', 'POST', '/api/setup/users', {
        name: 'E2E Enlaces',
        email,
        permissionSetKeys: [setKey],
      });
      expect(invited.status(), await invited.text()).toBe(201);
      userId = ((await invited.json()) as { id: string }).id;
      const token = tokenOf(await waitForMail(email, 1));

      const person = { slug: 'bravik' as const, email, displayName: 'E2E Enlaces' };
      const signIn = async () => {
        const context = await browser.newContext();
        const own = await context.newPage();
        await own.goto(tenantUrl('bravik', '/login'));
        await own.getByLabel('Correo electrónico').fill(person.email);
        await own.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
        await own.getByRole('button', { name: 'Iniciar sesión' }).click();
        await own.waitForURL((url) => url.pathname !== '/login');
        return { context, page: own };
      };

      const redeem = await browser.newPage();
      await redeem.goto(tenantUrl('bravik', `/restablecer-contrasena?token=${token}`));
      await redeem.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
      await redeem.getByLabel('Repetí la contraseña').fill(PASSWORD);
      await redeem.getByRole('button', { name: 'Guardar contraseña' }).click();
      await redeem.waitForURL('**/login?reset=ok');
      await redeem.close();

      const orderUrl = tenantUrl('bravik', `/sellium/orders/${order.id}`);
      // The references of a record are listed in «Relacionados».
      const openReferences = (own: Page) => own.getByRole('tab', { name: /^Relacionados/ }).click();

      const allowed = await signIn();
      await allowed.page.goto(orderUrl);
      await expect(allowed.page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();
      await openReferences(allowed.page);
      // The customer is said twice, in the key data and in «Relacionados»: both are links to it.
      const links = allowed.page.getByRole('main').getByRole('link', { name: new RegExp(customerName) });
      await expect(links).toHaveCount(2);
      for (const link of await links.all()) {
        await expect(link).toHaveAttribute('href', `/sellium/customers/${customer.id}`);
      }
      await allowed.page.getByRole('tabpanel', { name: /^Relacionados/ }).getByRole('link', { name: new RegExp(customerName) }).click();
      await expect(allowed.page).toHaveURL(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(allowed.page.getByRole('heading', { name: customerName })).toBeVisible();
      await allowed.context.close();

      const narrowed = await bff(page, 'bravik', 'PUT', `/api/setup/permission-sets/${setKey}`, { grants: READ });
      expect(narrowed.status(), await narrowed.text()).toBe(200);
      const refused = await signIn();
      await refused.page.goto(orderUrl);
      await openReferences(refused.page);
      await expect(refused.page.getByText('No tenés permiso para verlo').first()).toBeVisible();
      await expect(refused.page.getByText(customerName)).toHaveCount(0);
      await expect(refused.page.locator(`a[href*="${customer.id}"]`)).toHaveCount(0);
      await expect(refused.page.getByText(customer.id)).toHaveCount(0);
      await refused.page.goto(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(refused.page.getByText('No tenés permiso para ver esto')).toBeVisible();
      await refused.context.close();
    } finally {
      if (userId) {
        await bff(admin.page, 'bravik', 'DELETE', `/api/setup/users/${userId}/permission-sets/${setKey}`);
        await bff(admin.page, 'bravik', 'POST', `/api/setup/users/${userId}/deactivate`);
      }
      await bff(admin.page, 'bravik', 'DELETE', `/api/setup/permission-sets/${setKey}`);
      await admin.context.close();
    }
  });
});
