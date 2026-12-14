import { test, expect } from '@playwright/test';
import { hasMailbox, tokenOf, waitForMail } from './mailbox';
import { USERS, login, tenantUrl, unique } from './support';

/**
 * user-onboarding (S1, S2, S4): the admin invites a user from Setup › Usuarios, the invitation
 * arrives at the SMTP sink, the link creates the password and the login works; then the user
 * forgets the password, asks for a link on the login page, resets it and logs in again.
 * Serial: the second test continues with the user the first one invited.
 */
const SLUG = 'acme' as const;
const email = `nueva.${Date.now().toString(36)}@example.test`;
const name = unique('Nueva Persona');
const FIRST_PASSWORD = 'Primera-clave-e2e-1';
const SECOND_PASSWORD = 'Segunda-clave-e2e-2';

test.describe.configure({ mode: 'serial' });
test.skip(!hasMailbox(), 'needs the SMTP sink of scripts/e2e/run-e2e.sh (E2E_MAIL_DIR)');

async function loginWith(page: import('@playwright/test').Page, password: string) {
  await page.goto(tenantUrl(SLUG, '/login'));
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  // A user with no permission sets lands on /inicio ("sin aplicaciones"): any page but /login.
  await page.waitForURL((url) => url.pathname !== '/login');
  await expect(page.getByRole('alert').filter({ hasText: 'incorrectos' })).toHaveCount(0);
}

test('admin invites a user, the user creates the password from the emailed link and logs in', async ({
  browser,
}) => {
  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await login(admin, USERS.acmeAdmin);

  await admin.goto(tenantUrl(SLUG, '/setup/administracion/users'));
  await admin.getByRole('button', { name: 'Nuevo usuario' }).click();
  const dialog = admin.getByRole('dialog', { name: 'Nuevo usuario' });
  await dialog.getByLabel('Nombre').fill(name);
  await dialog.getByLabel('Correo electrónico').fill(email);
  await dialog.getByRole('button', { name: 'Crear e invitar' }).click();
  await expect(admin.getByText(`Le enviamos la invitación a ${email}`)).toBeVisible();
  await expect(admin.getByText(email, { exact: true })).toBeVisible();

  // The same email again is refused inline.
  await admin.getByRole('button', { name: 'Nuevo usuario' }).click();
  const again = admin.getByRole('dialog', { name: 'Nuevo usuario' });
  await again.getByLabel('Nombre').fill(name);
  await again.getByLabel('Correo electrónico').fill(email);
  await again.getByRole('button', { name: 'Crear e invitar' }).click();
  await expect(again.getByText('Ya existe un usuario con ese correo.')).toBeVisible();
  await again.getByRole('button', { name: 'Cancelar' }).click();
  await adminContext.close();

  // The person opens the link with no session at all.
  const invitation = await waitForMail(email, 1);
  expect(invitation.subject).toContain('Te invitaron');
  const token = tokenOf(invitation);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${token}`));
  await expect(page.getByRole('heading', { name: 'Creá tu contraseña' })).toBeVisible();
  // The token is gone from the address bar.
  await expect(page).toHaveURL(/\/restablecer-contrasena$/);

  await page.getByLabel('Contraseña', { exact: true }).fill(FIRST_PASSWORD);
  await page.getByLabel('Repetir contraseña').fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Crear contraseña' }).click();
  await page.waitForURL('**/login?reset=ok');
  await expect(page.getByText('Listo, ya podés iniciar sesión')).toBeVisible();

  await loginWith(page, FIRST_PASSWORD);

  // The link is single-use.
  const spent = await ctx.newPage();
  await spent.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${token}`));
  await expect(spent.getByText('El enlace no es válido o ya se usó.')).toBeVisible();
  await ctx.close();
});

test('forgot password: link from the login page, new password, login works', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(tenantUrl(SLUG, '/login'));
  await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click();
  await page.waitForURL('**/olvide-contrasena');

  // An unknown email gets the very same message and no mail.
  const message =
    'Si el correo está registrado, te enviamos un enlace para restablecer tu contraseña. Revisá tu bandeja (y spam).';
  await page.getByLabel('Correo electrónico').fill(`nadie.${Date.now().toString(36)}@example.test`);
  await page.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(page.getByText(message)).toBeVisible();

  await page.goto(tenantUrl(SLUG, '/olvide-contrasena'));
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(page.getByText(message)).toBeVisible();

  // Mail 1 was the invitation; mail 2 is the recovery link.
  const recovery = await waitForMail(email, 2);
  expect(recovery.subject).toContain('Restablecer');
  await page.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${tokenOf(recovery)}`));
  await expect(page.getByRole('heading', { name: 'Elegí una contraseña nueva' })).toBeVisible();

  // A mismatch is caught on the page; a good pair goes through.
  await page.getByLabel('Contraseña', { exact: true }).fill(SECOND_PASSWORD);
  await page.getByLabel('Repetir contraseña').fill(`${SECOND_PASSWORD}-x`);
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'no coincide' })).toBeVisible();
  await page.getByLabel('Repetir contraseña').fill(SECOND_PASSWORD);
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await page.waitForURL('**/login?reset=ok');
  await expect(page.getByText('Listo, ya podés iniciar sesión')).toBeVisible();

  // The old password stopped working; the new one logs in.
  await page.goto(tenantUrl(SLUG, '/login'));
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(FIRST_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Correo o contraseña incorrectos.' })).toBeVisible();
  await loginWith(page, SECOND_PASSWORD);
  await ctx.close();
});
