import { test, expect } from '@playwright/test';
import { hasMailbox, tokenOf, waitForMail } from './mailbox';
import { accountMenuButton, apiCall, bff, tenantUrl } from './support';

/**
 * S29: a user created by `provision` is INVITED by e-mail: no password is printed or known. The
 * tenant `e2e-provisioned` is created by the real `provision` command in scripts/e2e/run-e2e.sh
 * against the SMTP sink; the invitation sits in E2E_MAIL_DIR. The user has no usable password until
 * the link is redeemed (the forced "cambiar contraseña" page needs a login, which an invited user
 * cannot do, so it is no longer reachable from provisioning). One serial test: the link is single-use.
 */
const EMAIL = process.env.E2E_PROVISIONED_EMAIL ?? '';
const PASSWORD = 'Nueva-clave-e2e-segura-1';
const SLUG = 'e2e-provisioned' as const;

test.describe('provisioned user invitation', () => {
  test.skip(!EMAIL || !hasMailbox(), 'needs the provisioned user and SMTP sink of scripts/e2e/run-e2e.sh');

  test('opens the invitation link, creates a password and logs in', async ({ page }) => {
    const invitation = await waitForMail(EMAIL, 1);
    expect(invitation.subject).toContain('Te invitaron');
    const token = tokenOf(invitation);

    // Before redeeming the link the account cannot log in with any password.
    await page.goto(tenantUrl(SLUG, '/login'));
    await page.getByLabel('Correo electrónico').fill(EMAIL);
    await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Correo o contraseña incorrectos.' })).toBeVisible();

    await page.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${token}`));
    await expect(page.getByRole('heading', { name: 'Creá tu contraseña' })).toBeVisible();
    await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Repetí la contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Guardar contraseña' }).click();
    await page.waitForURL('**/login?reset=ok');

    await page.getByLabel('Correo electrónico').fill(EMAIL);
    await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    // Landing: an app, or "sin aplicaciones" (/inicio); never the forced change page.
    await page.waitForURL((url) => url.pathname !== '/login' && url.pathname !== '/account/password');
    await expect(accountMenuButton(page)).toBeVisible();

    // Redeeming the invitation cleared the one-time flag: /me says so and the API is open.
    const me = await bff(page, SLUG, 'GET', '/api/auth/me');
    expect(me.status()).toBe(200);
    expect(((await me.json()) as { user: { mustChangePassword: boolean } }).user.mustChangePassword).toBe(false);
    const session = (await page.context().cookies()).find((c) => c.name === 'vantegrate_session');
    expect(session).toBeTruthy();
    const open = await apiCall(SLUG, 'GET', '/api/v1/objects/Customer/records', {
      headers: { Cookie: `vantegrate_session=${session!.value}` },
    });
    expect((open.body as { code?: string }).code).not.toBe('PASSWORD_CHANGE_REQUIRED');

    // The link is single-use.
    const spent = await page.context().newPage();
    await spent.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${token}`));
    await expect(spent.getByText('El enlace no es válido o ya se usó.')).toBeVisible();
  });
});
