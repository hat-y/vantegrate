import { test, expect, type Browser, type Page } from '@playwright/test';
import { hasMailbox, tokenOf, waitForMail } from './mailbox';
import { USERS, bff, loginAs, tenantUrl, unique } from './support';

/**
 * setup-vantegrate-look T13 (S13, S14): «Mi perfil» shows where one's account is open and closing
 * one really takes that browser to /login; a person changes their own email, confirmed through the
 * mail; Setup › Usuarios says when each person last signed in. The person is invited by the test, so
 * no seeded account is touched.
 */
const SLUG = 'acme' as const;
const run = Date.now().toString(36);
const email = `sesiones.${run}@example.test`;
const newEmail = `sesiones.nuevo.${run}@example.test`;
const name = unique('Persona Sesiones');
const PASSWORD = 'Sesiones-clave-e2e-1';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

test.describe.configure({ mode: 'serial' });
test.skip(!hasMailbox(), 'needs the SMTP sink of scripts/e2e/run-e2e.sh (E2E_MAIL_DIR)');

async function signIn(page: Page, address: string) {
  await page.goto(tenantUrl(SLUG, '/login'));
  await page.getByLabel('Correo electrónico').fill(address);
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
}

/** A browser of the person, signed in: a person with no sets lands on any page but /login. */
async function device(browser: Browser, userAgent?: string) {
  const context = await browser.newContext(userAgent ? { userAgent } : {});
  const page = await context.newPage();
  await signIn(page, email);
  await page.waitForURL((url) => url.pathname !== '/login');
  return { context, page };
}

async function expectSignedOut(page: Page) {
  await page.goto(tenantUrl(SLUG, '/account'));
  await page.waitForURL('**/login**');
}

const where = (page: Page) => page.getByRole('region', { name: 'Dónde está abierta' });
const row = (page: Page, text: string) => where(page).getByRole('row').filter({ hasText: text });

test('Usuarios says «Nunca entró» and then when the person signed in', async ({ browser }) => {
  const admin = await loginAs(browser, USERS.acmeAdmin);
  const invited = await bff(admin.page, SLUG, 'POST', '/api/setup/users', { email, name });
  expect(invited.status(), await invited.text()).toBeLessThan(300);

  await admin.page.goto(tenantUrl(SLUG, '/setup/administracion/users'));
  const person = admin.page.getByRole('row').filter({ hasText: email });
  await expect(person.getByText('Nunca entró')).toBeVisible();

  const context = await browser.newContext();
  const page = await context.newPage();
  const token = tokenOf(await waitForMail(email, 1));
  await page.goto(tenantUrl(SLUG, `/restablecer-contrasena?token=${token}`));
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repetí la contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Guardar contraseña' }).click();
  await page.waitForURL('**/login?reset=ok');
  await signIn(page, email);
  await page.waitForURL((url) => url.pathname !== '/login');
  await context.close();

  await admin.page.reload();
  await expect(person.getByText(/^Hoy, \d\d:\d\d$/)).toBeVisible();
  await person.getByRole('button', { name: `Abrir a ${name}` }).click();
  const card = admin.page.getByRole('region', { name: 'Ficha de la persona' });
  await expect(card.getByText('Último ingreso')).toBeVisible();
  await expect(card.getByText(/^Hoy, \d\d:\d\d$/)).toBeVisible();
  await admin.context.close();
});

test('closing another session takes that browser to /login and leaves this one in', async ({ browser }) => {
  const here = await device(browser);
  const phone = await device(browser, IPHONE);
  const third = await device(browser);

  await here.page.goto(tenantUrl(SLUG, '/account'));
  await expect(row(here.page, 'Esta sesión')).toContainText('Ahora');
  const other = row(here.page, 'Safari en iPhone');
  await expect(other).toHaveCount(1);
  await other.getByRole('button', { name: /^Cerrar la sesión/ }).click();
  await expect(here.page.getByText('Cerramos esa sesión.')).toBeVisible();
  await expect(row(here.page, 'Safari en iPhone')).toHaveCount(0);
  await expectSignedOut(phone.page);

  await where(here.page).getByRole('button', { name: 'Cerrar todas las demás' }).click();
  await here.page
    .getByRole('dialog', { name: 'Cerrar todas las demás' })
    .getByRole('button', { name: 'Cerrar sesiones' })
    .click();
  await expect(where(here.page).getByRole('button', { name: 'Cerrar todas las demás' })).toHaveCount(0);
  await expectSignedOut(third.page);

  await here.page.reload();
  await expect(row(here.page, 'Esta sesión')).toBeVisible();
  await row(here.page, 'Esta sesión').getByRole('button', { name: 'Cerrar la sesión actual' }).click();
  await here.page.getByRole('dialog', { name: 'Cerrar esta sesión' }).getByRole('button', { name: 'Cerrar sesión' }).click();
  await here.page.waitForURL('**/login');
  await expectSignedOut(here.page);
  for (const { context } of [here, phone, third]) await context.close();
});

test('a person changes their own email and signs in again with the new one', async ({ browser }) => {
  const mine = await device(browser);
  await mine.page.goto(tenantUrl(SLUG, '/account'));
  const access = mine.page.getByRole('region', { name: 'Cómo entrás' });
  await access.getByRole('button', { name: 'Cambiar correo' }).click();
  const dialog = mine.page.getByRole('dialog', { name: 'Cambiar correo' });
  await expect(dialog.getByText(/se cierran todas tus sesiones/)).toBeVisible();

  await dialog.getByLabel('Correo nuevo').fill(newEmail);
  await dialog.getByLabel('Tu contraseña').fill(`${PASSWORD}-mal`);
  await dialog.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('La contraseña actual no es correcta.');

  await dialog.getByLabel('Tu contraseña').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(dialog).toBeHidden();
  await expect(access.getByText(newEmail, { exact: true })).toBeVisible();
  await expect(access.getByText(/Falta confirmarlo\. El enlace vence/)).toBeVisible();

  // It is still there after a reload.
  await mine.page.reload();
  await expect(access.getByText(newEmail, { exact: true })).toBeVisible();

  const link = tokenOf(await waitForMail(newEmail, 1));
  const context = await browser.newContext();
  const confirm = await context.newPage();
  await confirm.goto(tenantUrl(SLUG, `/confirmar-email?token=${link}`));
  await confirm.getByRole('button', { name: 'Confirmar mi nuevo correo' }).click();
  await expect(confirm.getByRole('heading', { name: 'Listo, confirmamos tu correo' })).toBeVisible();

  // Every session was closed, also the one that asked.
  await expectSignedOut(mine.page);
  await signIn(confirm, email);
  await expect(confirm.getByRole('alert').filter({ hasText: 'incorrectos' })).toBeVisible();
  await signIn(confirm, newEmail);
  await confirm.waitForURL((url) => url.pathname !== '/login');
  await context.close();
  await mine.context.close();
});
