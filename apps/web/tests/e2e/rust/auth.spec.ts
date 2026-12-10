import { test, expect } from '@playwright/test';
import { PASSWORD, USERS, accountMenuButton, bff, login, tenantUrl } from './support';

/** S12: e-mail + password, tenant from the host. Real form, real cookies, real /me. */
test.describe('auth: email login and logout', () => {
  test('logs in by e-mail, /me answers the seeded user, logout ends the session', async ({ page }) => {
    await login(page, USERS.acmeAdmin);
    await expect(page).toHaveURL(/\/dashboard$/);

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
    await page.goto(tenantUrl('acme', '/dashboard'));
    await page.waitForURL('**/login');
  });

  test('a wrong password is refused and stays on the login', async ({ page }) => {
    await page.goto(tenantUrl('acme', '/login'));
    await page.getByLabel('Correo electrónico').fill(USERS.acmeAdmin.email);
    await page.getByLabel('Contraseña').fill(`${PASSWORD}-wrong`);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.locator('main [role="alert"]')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    const me = await bff(page, 'acme', 'GET', '/api/auth/me');
    expect(me.status()).toBe(401);
  });
});
