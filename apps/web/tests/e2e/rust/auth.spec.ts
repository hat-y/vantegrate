import { test, expect } from '@playwright/test';
import { LANDED_IN_APP, PASSWORD, USERS, accountMenuButton, bff, login, tenantUrl } from './support';

/** S12: e-mail + password, tenant from the host. Real form, real cookies, real /me. */
test.describe('auth: email login and logout', () => {
  test('logs in by e-mail, /me answers the seeded user, logout ends the session', async ({ page }) => {
    await login(page, USERS.acmeAdmin);
    // The landing (/inicio) sent the user straight into an app: there is no general home.
    expect(LANDED_IN_APP(new URL(page.url()))).toBe(true);
    await expect(accountMenuButton(page)).toBeVisible();

    const me = await bff(page, 'acme', 'GET', '/api/auth/me');
    expect(me.status()).toBe(200);
    const body = (await me.json()) as {
      user: { email: string; displayName: string; permissions: string[] };
    };
    expect(body.user.email).toBe(USERS.acmeAdmin.email);
    expect(body.user.displayName).toBe(USERS.acmeAdmin.displayName);
    expect(body.user.permissions).toContain('setup:manage');

    await accountMenuButton(page).click();
    await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
    await page.waitForURL('**/login');

    // The session is gone for the BFF and the app shell sends the visitor back to the login.
    const after = await bff(page, 'acme', 'GET', '/api/auth/me');
    expect(after.status()).toBe(401);
    await page.goto(tenantUrl('acme', '/inicio'));
    await page.waitForURL('**/login');
  });

  test('the old /dashboard bookmark and "/" land in an app, and the last app used is remembered', async ({ page }) => {
    await login(page, USERS.acmeAdmin);
    for (const path of ['/dashboard', '/']) {
      await page.goto(tenantUrl('acme', path));
      await page.waitForURL(LANDED_IN_APP);
      await expect(accountMenuButton(page)).toBeVisible();
    }
    const cookies = await page.context().cookies();
    const last = cookies.find((c) => c.name === 'vantegrate_last_app');
    expect(last?.value).toBeTruthy();
    const landed = new URL(page.url()).pathname.split('/')[1];
    expect(last?.value).toBe(landed);
  });

  test('a wrong password is refused and stays on the login', async ({ page }) => {
    await page.goto(tenantUrl('acme', '/login'));
    await page.getByLabel('Correo electrónico').fill(USERS.acmeAdmin.email);
    await page.getByLabel('Contraseña', { exact: true }).fill(`${PASSWORD}-wrong`);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page.locator('main [role="alert"]')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    const me = await bff(page, 'acme', 'GET', '/api/auth/me');
    expect(me.status()).toBe(401);
  });
});
