import { test, expect, type Page } from '@playwright/test';
import {
  USERS,
  bff,
  createRecord,
  login,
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
  test('Arconte permissions: a set with «Ver documentos» but not «Aprobar facturas» lists documents and is refused on approve', async ({
    browser,
  }) => {
    const admin = await loginAs(browser, USERS.bravikAdmin);
    let operator: Awaited<ReturnType<typeof loginAs>> | undefined;
    const label = unique('E2E Solo ver documentos');
    let operatorId: string | undefined;
    try {
      const { page } = admin;
      // The admin creates the set in the UI and turns on only «Ver documentos» (Arconte, app level).
      await page.goto(tenantUrl('bravik', '/setup/administracion/permission-sets'));
      await page.getByRole('button', { name: 'Nuevo conjunto' }).click();
      await page.getByLabel('Nombre', { exact: true }).fill(label);
      await page.getByRole('button', { name: 'Crear conjunto' }).click();
      await page.getByRole('tab', { name: /^Permisos/ }).click();
      await page.getByRole('table', { name: 'Apps' }).getByRole('button', { name: 'Arconte' }).click();
      await expect(page).toHaveURL(/[?&]app=arconte/);
      const arconte = page.getByRole('region', { name: 'Acciones' });
      await expect(arconte.getByRole('switch', { name: 'Aprobar facturas' })).toBeDisabled();
      await arconte.getByRole('switch', { name: 'Ver documentos' }).click();
      await expect(arconte.getByRole('switch', { name: 'Aprobar facturas' })).toBeEnabled();
      // No grant keys on screen (S13).
      await expect(page.getByText(/arconte_documents|tool\.arconte/)).toHaveCount(0);
      await page.getByRole('button', { name: 'Guardar cambios' }).click();
      await expect(page.getByText(/Guardaste los cambios/).first()).toBeVisible();

      const sets = (await (await bff(page, 'bravik', 'GET', '/api/setup/permission-sets')).json()) as {
        key: string;
        label: string;
        grants: string[];
      }[];
      const created = sets.find((x) => x.label === label);
      expect(created, 'the set exists').toBeTruthy();
      expect(created!.grants).toEqual(['arconte_documents:read']);
      // Opening the app is a separate grant (app access, outside this editor): add it so the BFF lets
      // the person in; the document grants stay exactly what the UI saved.
      const withApp = await bff(page, 'bravik', 'PUT', `/api/setup/permission-sets/${created!.key}`, {
        grants: [...created!.grants, 'app.arconte:visible'],
      });
      expect(withApp.status(), await withApp.text()).toBe(200);

      const { users } = (await (await bff(page, 'bravik', 'GET', '/api/setup/users')).json()) as {
        users: { id: string; email: string }[];
      };
      operatorId = users.find((u) => u.email === USERS.bravikOperator.email)?.id;
      expect(operatorId, 'the operator is listed').toBeTruthy();
      const assign = await bff(page, 'bravik', 'POST', `/api/setup/users/${operatorId}/permission-sets/${created!.key}`, {});
      expect(assign.status(), await assign.text()).toBe(201);

      // The BFF and the API apply it: reading works, approving is refused. The operator signs in
      // after the assignment (the session carries the grants it was opened with).
      operator = await loginAs(browser, USERS.bravikOperator);
      const op = operator.page;
      const list = await bff(op, 'bravik', 'GET', '/api/arconte/documents');
      expect(list.status(), `${await list.text()} grants=${(await grantsOf(op, 'bravik')).join(',')}`).toBe(200);
      const unknown = '0198a000-0000-7000-8000-000000000000';
      const denied = await bff(op, 'bravik', 'POST', `/api/arconte/documents/${unknown}/approve`, {});
      expect(denied.status(), await denied.text()).toBe(403);
      // The admin, who does hold the grant, gets past the check (the document does not exist).
      const allowed = await bff(page, 'bravik', 'POST', `/api/arconte/documents/${unknown}/approve`, {});
      expect(allowed.status(), await allowed.text()).toBe(404);
    } finally {
      // Restore the seed even when the test failed half way: the key is the server's (it is not derived
      // from the label), so find the set by its unique label and drop the assignment, then the set.
      const sets = await bff(admin.page, 'bravik', 'GET', '/api/setup/permission-sets')
        .then((r) => r.json() as Promise<{ key: string; label: string }[]>)
        .catch(() => [] as { key: string; label: string }[]);
      const leftover = sets.find((x) => x.label === label);
      if (leftover) {
        if (!operatorId) {
          const listed = await bff(admin.page, 'bravik', 'GET', '/api/setup/users')
            .then((r) => r.json() as Promise<{ users: { id: string; email: string }[] }>)
            .catch(() => ({ users: [] as { id: string; email: string }[] }));
          operatorId = listed.users.find((u) => u.email === USERS.bravikOperator.email)?.id;
        }
        if (operatorId) {
          await bff(
            admin.page,
            'bravik',
            'DELETE',
            `/api/setup/users/${operatorId}/permission-sets/${leftover.key}`,
          ).catch(() => undefined);
        }
        const removed = await bff(admin.page, 'bravik', 'DELETE', `/api/setup/permission-sets/${leftover.key}`).catch(
          () => undefined,
        );
        if (removed && removed.status() >= 400) {
          console.warn(`cleanup: could not delete set «${label}» (${removed.status()})`);
        }
      }
      await operator?.context.close();
      await admin.context.close();
    }
  });

  for (const width of [1280, 1440]) {
    test(`an app of «Permisos» lines its controls up in columns at ${width}px, without overflow`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      try {
        await login(page, USERS.bravikAdmin);
        await page.goto(tenantUrl('bravik', '/setup/administracion/permission-sets?key=operator&pane=apps&app=sellium'));
        const screens = page.getByRole('region', { name: 'Pantallas y datos' });
        const actions = page.getByRole('region', { name: 'Acciones' });
        await expect(actions.getByRole('switch').first()).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);

        // One column for «Puede entrar» / «En el menú», one for «Ver» and one for the switches of the actions.
        const columns = async (found: ReturnType<Page['getByRole']>) => {
          const xs: number[] = [];
          for (const el of await found.all()) {
            const box = await el.boundingBox();
            if (box) xs.push(Math.round(box.x + box.width / 2));
          }
          return xs;
        };
        for (const found of [
          screens.getByRole('combobox', { name: /^(Puede entrar a |En el menú: )/ }),
          screens.getByRole('checkbox', { name: /^Ver / }),
          actions.getByRole('switch'),
        ]) {
          const xs = await columns(found);
          expect(xs.length).toBeGreaterThan(1);
          expect(new Set(xs).size).toBe(1);
        }

        // Back returns to the list of apps.
        await page.getByRole('button', { name: 'Todas las apps' }).click();
        await expect(page.getByRole('table', { name: 'Apps' })).toBeVisible();
        await expect(page).toHaveURL(/pane=apps$/);
        await page.goBack();
        await expect(screens).toBeVisible();
      } finally {
        await context.close();
      }
    });
  }
});
