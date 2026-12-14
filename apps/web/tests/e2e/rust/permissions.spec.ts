import { test, expect, type Page } from '@playwright/test';
import {
  USERS,
  bff,
  createRecord,
  loginAs,
  tenantUrl,
  unique,
  type TenantSlug,
} from './support';

/**
 * Object permissions as the UI and the BFF enforce them (S21, S23). Capabilities come from the
 * seeded permission sets only (tenants/<slug>/tenant.toml): the admin holds every object action, the
 * bravik Sellium operator holds every Sellium action, the bravik seller reads customers/products and
 * can create orders, the acme agent has the sales_agent set minus the muting of `orders:delete`.
 */

async function grantsOf(page: Page, slug: TenantSlug): Promise<string[]> {
  const res = await bff(page, slug, 'GET', '/api/auth/me');
  expect(res.status()).toBe(200);
  return ((await res.json()) as { user: { permissions: string[] } }).user.permissions;
}

const createButton = (page: Page) => page.locator('[data-testid="create-entity-button"]:visible');

test.describe('permissions', () => {
  test('the admin holds every object action and operates Clientes, Productos and Pedidos', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const grants = await grantsOf(page, 'bravik');
      expect(grants).toEqual(
        expect.arrayContaining([
          'customers:read',
          'customers:create',
          'customers:edit',
          'customers:delete',
          'products:create',
          'products:edit',
          'orders:create',
          'orders:edit',
          'setup:manage',
        ]),
      );

      for (const [path, heading] of [
        ['/sellium/customers', 'Clientes'],
        ['/sellium/products', 'Productos'],
        ['/sellium/orders', 'Pedidos'],
      ] as const) {
        await page.goto(tenantUrl('bravik', path));
        await expect(page.getByRole('heading', { name: heading })).toBeVisible();
        await expect(createButton(page)).toBeVisible();
      }

      // A customer detail offers edit and both tabs.
      const customer = await createRecord(page, 'bravik', 'Customer', { Name: unique('E2E Cliente admin') });
      await page.goto(tenantUrl('bravik', `/sellium/customers/${customer.id}`));
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();
      await expect(page.locator('[data-testid="entity-detail-edit"]:visible')).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Detalles' })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Relacionados' })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('the Sellium operator holds every Sellium object action but not Setup', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikOperator);
    try {
      const grants = await grantsOf(page, 'bravik');
      for (const object of ['categories', 'customers', 'orders', 'products']) {
        for (const action of ['read', 'create', 'edit', 'delete', 'view_all', 'modify_all']) {
          expect(grants).toContain(`${object}:${action}`);
        }
      }
      expect(grants).not.toContain('setup:manage');

      for (const [path, heading] of [
        ['/sellium/customers', 'Clientes'],
        ['/sellium/products', 'Productos'],
        ['/sellium/orders', 'Pedidos'],
      ] as const) {
        await page.goto(tenantUrl('bravik', path));
        await expect(page.getByRole('heading', { name: heading })).toBeVisible();
        await expect(createButton(page)).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });

  test('the seller can create orders but not customers or products (UI and BFF)', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikSeller);
    try {
      const grants = await grantsOf(page, 'bravik');
      expect(grants).toEqual(
        expect.arrayContaining(['customers:read', 'customers:edit', 'orders:create', 'orders:edit', 'products:read']),
      );
      for (const denied of ['customers:create', 'customers:delete', 'products:create', 'products:edit', 'setup:manage']) {
        expect(grants).not.toContain(denied);
      }

      await page.goto(tenantUrl('bravik', '/sellium/customers'));
      await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();
      await expect(createButton(page)).toHaveCount(0);

      await page.goto(tenantUrl('bravik', '/sellium/products'));
      await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
      await expect(createButton(page)).toHaveCount(0);

      await page.goto(tenantUrl('bravik', '/sellium/orders'));
      await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible();
      await expect(createButton(page)).toBeVisible();

      // The BFF repeats the check: no create capability, no upstream call.
      const customer = await bff(page, 'bravik', 'POST', '/api/objects/Customer/records', {
        data: { Name: unique('E2E Cliente denegado') },
      });
      expect(customer.status()).toBe(403);
      const product = await bff(page, 'bravik', 'POST', '/api/objects/Product/records', {
        data: { Name: unique('E2E Producto denegado') },
      });
      expect(product.status()).toBe(403);
    } finally {
      await context.close();
    }
  });

  test('the sales agent is read-only on products and loses orders:delete to the group muting', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAgent);
    try {
      const grants = await grantsOf(page, 'acme');
      expect(grants).toEqual(
        expect.arrayContaining(['customers:read', 'customers:edit', 'orders:create', 'orders:edit', 'products:read']),
      );
      for (const denied of ['customers:create', 'products:edit', 'products:create', 'orders:delete', 'setup:manage']) {
        expect(grants).not.toContain(denied);
      }

      await page.goto(tenantUrl('acme', '/sellium/products'));
      await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible();
      await expect(createButton(page)).toHaveCount(0);

      const product = await bff(page, 'acme', 'POST', '/api/objects/Product/records', {
        data: { Name: unique('E2E Producto denegado') },
      });
      expect(product.status()).toBe(403);
    } finally {
      await context.close();
    }
  });
});
