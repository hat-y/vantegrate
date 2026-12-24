import { test, expect } from '@playwright/test';
import { USERS, accountMenuButton, bff, loginAs, tenantUrl, unique } from './support';

/**
 * user-profile S1, S2: the user menu shows the name and the main permission set below it; a person
 * renames themselves from «Mi perfil» (user menu) and an administrator renames anybody from Setup ›
 * Usuarios. The seeded operator is renamed and put back at the end (the name is shared state).
 */
const OPERATOR = USERS.bravikOperator;
const ADMIN = USERS.bravikAdmin;

async function restoreOperatorName(admin: Awaited<ReturnType<typeof loginAs>>['page']) {
  const list = await bff(admin, 'bravik', 'GET', '/api/setup/users');
  const { users } = (await list.json()) as { users: { id: string; email: string }[] };
  const id = users.find((u) => u.email === OPERATOR.email)?.id;
  expect(id).toBeTruthy();
  const res = await bff(admin, 'bravik', 'PATCH', `/api/setup/users/${id}/details`, {
    displayName: OPERATOR.displayName,
    jobTitle: null,
    phone: null,
  });
  expect(res.status()).toBe(200);
}

test('a person renames themselves and sees the new name and their permission set in the user menu', async ({
  browser,
}) => {
  const adminSession = await loginAs(browser, ADMIN);
  const { context, page } = await loginAs(browser, OPERATOR);
  const newName = unique('Operadora');
  try {
    // Name and permission set are in the menu button before any rename.
    const me = await bff(page, 'bravik', 'GET', '/api/auth/me');
    const body = (await me.json()) as {
      user: { permissionSetLabel?: string | null; roleLabel?: unknown };
    };
    const permissionSetLabel = body.user.permissionSetLabel;
    expect(permissionSetLabel).toBeTruthy();
    expect(body.user.roleLabel).toBeUndefined();
    await expect(accountMenuButton(page)).toHaveAccessibleName(
      `Cuenta de ${OPERATOR.displayName}, ${permissionSetLabel}`,
    );

    await accountMenuButton(page).click();
    await page.getByRole('menuitem', { name: 'Mi perfil' }).click();
    await page.waitForURL('**/account');
    await page.getByRole('heading', { name: 'Mi perfil' }).waitFor();
    const access = page.getByRole('region', { name: 'Cómo entrás' });
    await expect(access.getByText(OPERATOR.email, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Tu cuenta' }).getByText(permissionSetLabel as string, { exact: true }),
    ).toBeVisible();
    await page.getByLabel('Nombre', { exact: true }).fill(newName);
    await page.getByLabel('Cargo (opcional)').fill('Operadora de depósito');
    await page.getByLabel('Teléfono (opcional)').fill('+54 341 555-0198');
    await page.getByRole('region', { name: 'Datos personales' }).getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Guardamos tus datos')).toBeVisible();

    await expect(accountMenuButton(page)).toHaveAccessibleName(`Cuenta de ${newName}, ${permissionSetLabel}`);
    await page.reload();
    await expect(accountMenuButton(page)).toHaveAccessibleName(`Cuenta de ${newName}, ${permissionSetLabel}`);
    await expect(page.getByLabel('Cargo (opcional)')).toHaveValue('Operadora de depósito');
    await expect(page.getByLabel('Teléfono (opcional)')).toHaveValue('+54 341 555-0198');
  } finally {
    await restoreOperatorName(adminSession.page);
    await context.close();
    await adminSession.context.close();
  }
});

test('an administrator renames a user from Setup › Usuarios and the user sees it', async ({
  browser,
}) => {
  const adminSession = await loginAs(browser, ADMIN);
  const admin = adminSession.page;
  const newName = unique('Renombrado');
  try {
    await admin.goto(tenantUrl('bravik', '/setup/administracion/users'));
    // The redesigned Setup opens the person's detail first; «Editar datos» lives in its profile panel.
    await admin
      .locator('tr', { hasText: OPERATOR.email })
      .getByRole('button', { name: /^Abrir a / })
      .click();
    await admin.getByRole('button', { name: `Editar datos de ${OPERATOR.email}` }).click();
    const dialog = admin.getByRole('dialog', { name: 'Editar datos' });
    await dialog.getByLabel('Nombre').fill(newName);
    await dialog.getByRole('button', { name: 'Guardar' }).click();
    await expect(admin.getByText(`Guardamos los datos de ${newName}`)).toBeVisible();
    // The detail shows the name in its header and in the profile panel.
    await expect(admin.getByText(newName, { exact: true }).first()).toBeVisible();

    const { context, page } = await loginAs(browser, OPERATOR);
    await expect(accountMenuButton(page)).toContainText(newName);
    await context.close();
  } finally {
    await restoreOperatorName(admin);
    await adminSession.context.close();
  }
});
