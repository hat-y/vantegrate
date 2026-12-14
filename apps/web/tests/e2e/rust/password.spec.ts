import { test, expect } from '@playwright/test';
import { accountMenuButton, apiCall, bff, tenantUrl } from './support';

/**
 * S29: a user created by `provision` holds a one-time password. The tenant `e2e-provisioned`
 * is created by the real `provision` command in scripts/e2e/run-e2e.sh, which hands the
 * printed email and password to this spec. One test, because the password changes for good.
 */
const EMAIL = process.env.E2E_PROVISIONED_EMAIL ?? '';
const TEMPORARY = process.env.E2E_PROVISIONED_PASSWORD ?? '';
const NEW_PASSWORD = 'Nueva-clave-e2e-segura-1';
const SLUG = 'e2e-provisioned' as const;

test.describe('temporary password', () => {
  test.skip(!EMAIL || !TEMPORARY, 'needs the provisioned user of scripts/e2e/run-e2e.sh');

  test('is forced to the change page, changes the password and logs in with the new one', async ({
    page,
  }) => {
    await page.goto(tenantUrl(SLUG, '/login'));
    await page.getByLabel('Correo electrónico').fill(EMAIL);
    await page.getByLabel('Contraseña', { exact: true }).fill(TEMPORARY);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();

    // The login works, but every page of the app leads to the change page.
    await page.waitForURL('**/account/password');
    await expect(page.getByRole('heading', { name: 'Cambiar contraseña' })).toBeVisible();
    await expect(page.getByText('Tu contraseña es temporal')).toBeVisible();
    await page.goto(tenantUrl(SLUG, '/inicio'));
    await page.waitForURL('**/account/password');

    // The API agrees: /me says so and any other route is refused.
    const me = await bff(page, SLUG, 'GET', '/api/auth/me');
    expect(me.status()).toBe(200);
    expect(((await me.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(true);
    // Straight to the Rust API with the browser's session (the BFF maps its own schema check).
    const session = (await page.context().cookies()).find((c) => c.name === 'vantegrate_session');
    expect(session).toBeTruthy();
    const gated = await apiCall(SLUG, 'GET', '/api/v1/objects/Customer/records', {
      headers: { Cookie: `vantegrate_session=${session!.value}` },
    });
    expect(gated.status).toBe(403);
    expect((gated.body as { code?: string }).code).toBe('PASSWORD_CHANGE_REQUIRED');

    // A wrong current password is refused and nothing changes.
    await page.getByLabel('Contraseña actual').fill('no-es-la-contraseña-1');
    await page.getByLabel('Nueva contraseña', { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel('Repetir nueva contraseña').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
    // (Next injects its own role=alert route announcer: match ours by text.)
    await expect(
      page.getByRole('alert').filter({ hasText: 'La contraseña actual no es correcta.' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/account\/password$/);

    // The right one unlocks the app without logging in again.
    await page.getByLabel('Contraseña actual').fill(TEMPORARY);
    await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
    // The change page is left for the landing: an app, or "sin aplicaciones" (/inicio) when the
    // provisioned tenant has no app the user can see.
    await page.waitForURL((url) => url.pathname !== '/account/password' && url.pathname !== '/login');
    await expect(accountMenuButton(page)).toBeVisible();
    const after = await bff(page, SLUG, 'GET', '/api/auth/me');
    expect(((await after.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(false);

    // The old password is dead, the new one logs in (and nothing forces a change any more).
    await accountMenuButton(page).click();
    await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
    await page.waitForURL('**/login');
    await page.getByLabel('Correo electrónico').fill(EMAIL);
    await page.getByLabel('Contraseña', { exact: true }).fill(TEMPORARY);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page.locator('main [role="alert"]')).toBeVisible();
    await page.getByLabel('Contraseña', { exact: true }).fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    // Same landing as above: no forced change any more.
    await page.waitForURL((url) => url.pathname !== '/login' && url.pathname !== '/account/password');
    expect(new URL(page.url()).pathname).not.toBe('/account/password');
  });
});
