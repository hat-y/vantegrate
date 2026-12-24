import { test, expect, type Page } from '@playwright/test';
import { PASSWORD, USERS, bff, loginAs, tenantUrl, unique } from './support';

/**
 * user-admin S1, S4, S5: an administrator renames another person, deactivates and reactivates them
 * (while inactive they cannot log in) and closes their sessions, all from Setup › Usuarios. The seeded
 * operator is the target and is put back (name and active) at the end: the data is shared state.
 */
const ADMIN = USERS.bravikAdmin;
const TARGET = USERS.bravikOperator;

async function targetId(admin: Page): Promise<string> {
  const list = await bff(admin, 'bravik', 'GET', '/api/setup/users');
  const { users } = (await list.json()) as { users: { id: string; email: string }[] };
  const id = users.find((u) => u.email === TARGET.email)?.id;
  expect(id).toBeTruthy();
  return id as string;
}

async function openTarget(admin: Page) {
  await admin.goto(tenantUrl('bravik', '/setup/administracion/users'));
  await admin
    .locator('tr', { hasText: TARGET.email })
    .getByRole('button', { name: /^Abrir a / })
    .click();
  return admin.locator('main :is([data-setup-panel], [data-setup-box])');
}

async function loginRefused(browser: Parameters<typeof loginAs>[0]): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(tenantUrl('bravik', '/login'));
  await page.getByLabel('Correo electrónico').fill(TARGET.email);
  await page.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('main [role="alert"]')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await context.close();
}

test('an administrator renames, deactivates, reactivates and signs out another person', async ({ browser }) => {
  const adminSession = await loginAs(browser, ADMIN);
  const admin = adminSession.page;
  const id = await targetId(admin);
  const newName = unique('Operadora');
  try {
    const side = await openTarget(admin);
    // The profile panel has no «Próximamente» left (the Setup sidebar has its own, not part of this).
    await expect(side.getByText('Próximamente')).toHaveCount(0);

    // S1: rename, the header follows.
    await side.getByRole('button', { name: `Editar datos de ${TARGET.email}` }).click();
    const rename = admin.getByRole('dialog', { name: 'Editar datos' });
    await rename.getByLabel('Nombre').fill(newName);
    await rename.getByRole('button', { name: 'Guardar' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: newName })).toBeVisible();

    // S5: close their sessions. The person's open session stops working at once.
    const operator = await loginAs(browser, TARGET);
    expect((await bff(operator.page, 'bravik', 'GET', '/api/auth/me')).status()).toBe(200);
    await side.getByRole('button', { name: 'Cerrar sus sesiones' }).click();
    await admin.getByRole('dialog', { name: 'Cerrar sesiones' }).getByRole('button', { name: 'Cerrar sesiones' }).click();
    await expect(admin.getByText(`Cerramos las sesiones de ${newName}.`)).toBeVisible();
    await expect.poll(async () => (await bff(operator.page, 'bravik', 'GET', '/api/auth/me')).status()).toBe(401);
    await operator.context.close();

    // S4: deactivate. The pill changes and they cannot log in.
    await side.getByRole('button', { name: 'Desactivar' }).click();
    await admin.getByRole('dialog', { name: `Desactivar a ${newName}` }).getByRole('button', { name: 'Desactivar' }).click();
    await expect(admin.getByText(`Desactivamos a ${newName}.`)).toBeVisible();
    await expect(side.getByText('Inactivo', { exact: true })).toBeVisible();
    await expect(side.getByRole('button', { name: 'Cambiar correo' })).toHaveCount(0);
    await loginRefused(browser);

    // S4: reactivate. The same password works again.
    await side.getByRole('button', { name: 'Reactivar' }).click();
    await admin.getByRole('dialog', { name: `Reactivar a ${newName}` }).getByRole('button', { name: 'Reactivar' }).click();
    await expect(admin.getByText(`Reactivamos a ${newName}.`)).toBeVisible();
    await expect(side.getByText('Activo', { exact: true })).toBeVisible();
    const back = await loginAs(browser, TARGET);
    await back.context.close();
  } finally {
    await bff(admin, 'bravik', 'POST', `/api/setup/users/${id}/reactivate`);
    await bff(admin, 'bravik', 'PATCH', `/api/setup/users/${id}/details`, { displayName: TARGET.displayName, jobTitle: null, phone: null });
    await adminSession.context.close();
  }
});

test('an administrator cannot deactivate themselves: the button is not offered', async ({ browser }) => {
  const adminSession = await loginAs(browser, ADMIN);
  const admin = adminSession.page;
  try {
    await admin.goto(tenantUrl('bravik', '/setup/administracion/users'));
    await admin
      .locator('tr', { hasText: ADMIN.email })
      .getByRole('button', { name: /^Abrir a / })
      .click();
    const side = admin.locator('main :is([data-setup-panel], [data-setup-box])');
    await expect(side.getByText('No podés desactivar tu propia cuenta.')).toBeVisible();
    await expect(side.getByRole('button', { name: 'Desactivar' })).toHaveCount(0);
  } finally {
    await adminSession.context.close();
  }
});
