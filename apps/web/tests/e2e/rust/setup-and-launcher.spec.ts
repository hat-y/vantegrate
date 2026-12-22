import { test, expect } from '@playwright/test';
import { USERS, accountMenuButton, bff, loginAs, tenantUrl } from './support';

/** S23: the admin is whoever holds `setup:manage`; the launcher lists what the caller is granted. */
test.describe('setup visibility', () => {
  test('Setup is hidden for the operator and visible for the admin (setup:manage)', async ({ browser }) => {
    const operator = await loginAs(browser, USERS.bravikOperator);
    try {
      const me = await bff(operator.page, 'bravik', 'GET', '/api/auth/me');
      const perms = ((await me.json()) as { user: { permissions: string[] } }).user.permissions;
      expect(perms).not.toContain('setup:manage');

      await expect(accountMenuButton(operator.page)).toBeVisible();
      await expect(operator.page.getByTestId('suite-bar-setup')).toHaveCount(0);
      await accountMenuButton(operator.page).click();
      await expect(operator.page.getByRole('menuitem', { name: 'Cerrar sesión' })).toBeVisible();
      await expect(operator.page.getByRole('menuitem', { name: 'Configuración' })).toHaveCount(0);
    } finally {
      await operator.context.close();
    }

    const admin = await loginAs(browser, USERS.bravikAdmin);
    try {
      const me = await bff(admin.page, 'bravik', 'GET', '/api/auth/me');
      const perms = ((await me.json()) as { user: { permissions: string[] } }).user.permissions;
      expect(perms).toContain('setup:manage');

      await expect(admin.page.getByTestId('suite-bar-setup')).toBeVisible();
      await accountMenuButton(admin.page).click();
      await admin.page.getByRole('menuitem', { name: 'Configuración' }).click();
      await admin.page.waitForURL('**/setup');
    } finally {
      await admin.context.close();
    }
  });

  test('every Arconte Setup page opens for a licensed admin', async ({ browser }) => {
    const admin = await loginAs(browser, USERS.bravikAdmin);
    try {
      for (const [slug, title, setting] of [
        ['canales', 'Canales y exportación', 'Formato para exportar'],
        ['lectura', 'Lectura y aprobación', 'Comparar con el código del documento'],
        ['alertas', 'Alertas', 'Avisar cuando algo no es normal'],
      ]) {
        const res = await admin.page.goto(tenantUrl('bravik', `/setup/arconte/${slug}`));
        expect(res?.status(), slug).toBe(200);
        await expect(admin.page.getByRole('heading', { level: 1, name: title })).toBeVisible();
        await expect(admin.page.getByText(setting, { exact: true })).toBeVisible();
      }

      // The former pages lead to the ones that hold their settings now.
      for (const [former, slug] of [
        ['fiscal', 'lectura'],
        ['pantallas', 'canales'],
      ]) {
        await admin.page.goto(tenantUrl('bravik', `/setup/arconte/${former}`));
        await expect(admin.page).toHaveURL(new RegExp(`/setup/arconte/${slug}$`));
      }

      await admin.page.goto(tenantUrl('bravik', '/setup/arconte/resumen'));
      await expect(admin.page.getByRole('heading', { level: 1, name: 'Resumen de Arconte' })).toBeVisible();
    } finally {
      await admin.context.close();
    }
  });
});

test.describe('app launcher', () => {
  async function openLauncher(page: import('@playwright/test').Page) {
    await page.getByRole('button', { name: 'Selector de aplicación' }).click();
    const launcher = page.getByTestId('app-launcher');
    await expect(launcher).toBeVisible();
    return launcher;
  }

  test('shows only the apps and tabs the user is granted and the tenant is licensed for', async ({ browser }) => {
    // acme declares no `modules`, so the seed licenses every module (seed.rs licensed_modules);
    // what the agent sees is decided by its grants: tab.sellium.orders:visible but no
    // categories:read and no app.arconte:visible.
    const agent = await loginAs(browser, USERS.acmeAgent);
    try {
      const launcher = await openLauncher(agent.page);
      await expect(launcher.getByTestId('app-launcher-tile')).toHaveCount(1);
      await expect(launcher.getByTestId('app-launcher-tile')).toContainText('Sellium');
      const tabs = launcher.getByTestId('app-launcher-tabs');
      await expect(tabs).toContainText('Clientes');
      await expect(tabs).toContainText('Productos');
      await expect(tabs).toContainText('Pedidos');
      for (const hidden of ['Categorías', 'Consola']) {
        await expect(tabs).not.toContainText(hidden);
      }
      await expect(launcher).not.toContainText('Arconte');
    } finally {
      await agent.context.close();
    }

    const admin = await loginAs(browser, USERS.acmeAdmin);
    try {
      const launcher = await openLauncher(admin.page);
      // The admin also holds app.arconte:visible (every module is licensed in acme).
      await expect(launcher.getByTestId('app-launcher-tile')).toHaveCount(2);
      await expect(launcher).toContainText('Arconte');
      const tabs = launcher.getByTestId('app-launcher-tabs');
      // The admin holds every object and tab grant, and acme licenses every module.
      for (const shown of ['Clientes', 'Productos', 'Categorías', 'Pedidos', 'Consola']) {
        await expect(tabs).toContainText(shown);
      }
    } finally {
      await admin.context.close();
    }

    // bravik licenses orders, chat and Arconte: the admin sees Sellium with both tabs and Arconte.
    // (An unlicensed app staying hidden is pinned by modules_rust navigation_hides_an_unlicensed_app_and_tab.)
    const bravik = await loginAs(browser, USERS.bravikAdmin);
    try {
      const launcher = await openLauncher(bravik.page);
      await expect(launcher.getByTestId('app-launcher-tile')).toHaveCount(2);
      const tabs = launcher.getByTestId('app-launcher-tabs');
      for (const shown of ['Consola', 'Clientes', 'Pedidos']) {
        await expect(tabs).toContainText(shown);
      }
      await expect(launcher).toContainText('Arconte');
      // The same truth through the BFF (what feeds the launcher).
      const nav = await bff(bravik.page, 'bravik', 'GET', '/api/navigation');
      expect(nav.status()).toBe(200);
      expect(JSON.stringify(await nav.json())).toContain('arconte');
    } finally {
      await bravik.context.close();
    }
  });

  test('the launcher opens a granted tab', async ({ browser }) => {
    const agent = await loginAs(browser, USERS.acmeAgent);
    try {
      const launcher = await openLauncher(agent.page);
      await launcher.getByTestId('app-launcher-tabs').getByRole('button', { name: 'Clientes' }).click();
      await agent.page.waitForURL(tenantUrl('acme', '/sellium/customers'));
      await expect(agent.page.getByRole('heading', { name: 'Clientes' })).toBeVisible();
    } finally {
      await agent.context.close();
    }
  });
});
