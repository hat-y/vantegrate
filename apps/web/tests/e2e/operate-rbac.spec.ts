import { test, expect, type Page } from '@playwright/test';

/**
 * Operate E2E (no Chat Console): list / create / detail / Relacionados /
 * StatusPath + RBAC. Admin keeps full grants; operator writes objects;
 * viewer is read-only.
 */

const PASSWORD = process.env.E2E_PASSWORD ?? 'Bravik2025!';

type RoleUser = 'admin' | 'operator' | 'viewer';

async function login(page: Page, username: RoleUser): Promise<void> {
  await page.goto('/login');
  await page.getByPlaceholder('ej. admin').fill(username);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.includes('/login'), {
    timeout: 20_000,
  });
}

async function mePermissions(page: Page): Promise<string[]> {
  const res = await page.request.get('/api/auth/me');
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as { user?: { permissions?: unknown } };
  const list = body.user?.permissions;
  return Array.isArray(list)
    ? list.filter((key): key is string => typeof key === 'string')
    : [];
}

async function openFirstRecord(page: Page): Promise<boolean> {
  const table = page.getByTestId('entity-list-table').first();
  const empty = page.getByTestId('entity-list-empty').first();
  await expect(table.or(empty)).toBeVisible({ timeout: 20_000 });
  if (!(await table.isVisible())) return false;
  const link = table.locator('a').first();
  if (!(await link.isVisible())) return false;
  await link.click();
  await expect(page.getByTestId('entity-detail-header')).toBeVisible({
    timeout: 15_000,
  });
  return true;
}

test.describe.configure({ mode: 'serial' });

test.describe('Operate RBAC — admin (full)', () => {
  test('keeps object + admin grants and can operate Clientes / Productos / Pedidos', async ({
    page,
  }) => {
    await login(page, 'admin');
    const grants = await mePermissions(page);
    expect(grants).toEqual(
      expect.arrayContaining([
        'customers:read',
        'customers:write',
        'customers:delete',
        'products:write',
        'orders:write',
        'users:write',
        'roles:write',
        'custom_objects:write',
      ]),
    );

    await page.goto('/sellium/customers');
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('create-entity-button').first()).toBeVisible();

    const stamp = `E2E Admin ${Date.now()}`;
    await page.getByTestId('create-entity-button').first().click();
    const nameInput = page.locator('#field-Name, label[for="field-Name"] ~ div input').first();
    await expect(nameInput).toBeVisible({ timeout: 10_000 });
    await nameInput.fill(stamp);
    await page.getByRole('button', { name: /Crear cliente/i }).click();
    await expect(page.getByText(stamp).first()).toBeVisible({ timeout: 15_000 });

    await page.getByText(stamp).first().click();
    await expect(page.getByTestId('entity-detail-header')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('entity-detail-edit').first()).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Detalles' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Relacionados' })).toBeVisible();
    await page.getByRole('tab', { name: 'Relacionados' }).click();

    const statusPath = page.getByTestId('status-path');
    if (await statusPath.isVisible()) {
      const next = page.getByTestId('status-path-step-inactivo');
      if (await next.isVisible()) {
        await next.click();
        await page.getByTestId('status-path-confirm').click();
        await expect(page.getByTestId('status-path-step-inactivo')).toHaveAttribute(
          'data-state',
          'current',
          { timeout: 10_000 },
        );
      }
    }

    await page.goto('/sellium/products');
    await expect(page.getByRole('heading', { name: 'Productos' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('create-entity-button').first()).toBeVisible();

    await page.goto('/sellium/orders');
    await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('create-entity-button').first()).toBeVisible();
  });
});

test.describe('Operate RBAC — operator (write objects, not admin)', () => {
  test('can create/edit objects but does not get users:write or custom_objects:write', async ({
    page,
  }) => {
    await login(page, 'operator');
    const grants = await mePermissions(page);
    expect(grants).toEqual(
      expect.arrayContaining(['customers:read', 'customers:write', 'orders:write']),
    );
    expect(grants).not.toEqual(expect.arrayContaining(['users:write']));
    expect(grants).not.toEqual(expect.arrayContaining(['roles:write']));
    expect(grants).not.toEqual(expect.arrayContaining(['custom_objects:write']));

    await page.goto('/sellium/customers');
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('create-entity-button').first()).toBeVisible();
    const stamp = `E2E Op ${Date.now()}`;
    await page.getByTestId('create-entity-button').first().click();
    const nameInput = page.locator('#field-Name, label[for="field-Name"] ~ div input').first();
    await expect(nameInput).toBeVisible({ timeout: 10_000 });
    await nameInput.fill(stamp);
    await page.getByRole('button', { name: /Crear cliente/i }).click();
    await expect(page.getByText(stamp).first()).toBeVisible({ timeout: 15_000 });
    await page.getByText(stamp).first().click();
    await expect(page.getByTestId('entity-detail-header')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('entity-detail-edit').first()).toBeVisible();
  });
});

test.describe('Operate RBAC — viewer (read only)', () => {
  test('lists records but cannot create or edit', async ({ page }) => {
    await login(page, 'viewer');
    const grants = await mePermissions(page);
    expect(grants).toEqual(expect.arrayContaining(['customers:read', 'orders:read']));
    expect(grants).not.toEqual(expect.arrayContaining(['customers:write']));
    expect(grants).not.toEqual(expect.arrayContaining(['orders:write']));
    expect(grants).not.toEqual(expect.arrayContaining(['users:write']));

    await page.goto('/sellium/customers');
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('create-entity-button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '+ Nuevo' })).toHaveCount(0);

    const opened = await openFirstRecord(page);
    if (opened) {
      await expect(page.getByTestId('entity-detail-edit')).toHaveCount(0);
      const statusPath = page.getByTestId('status-path');
      if (await statusPath.isVisible()) {
        await expect(statusPath.getByRole('button')).toHaveCount(0);
      }
    }
  });
});
