import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { USERS, accountMenuButton, bff, loginAs, tenantUrl } from './support';

/**
 * S13, S19f: a person adds their own photo from «Mi perfil» and an administrator adds another
 * person's from Setup › Usuarios; both are seen in the header and in the list. The photos are removed
 * at the end (shared state).
 */
const ADMIN = USERS.bravikAdmin;
const TARGET = USERS.bravikOperator;

/** A plain 64 x 48 PNG. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(48, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3, 0x80)]);
  const pixels = Buffer.concat(Array.from({ length: 48 }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function upload(page: Page) {
  const window = page.getByRole('dialog', { name: 'Cambiar foto' });
  await window.locator('input[type=file]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: png() });
  await expect(window.getByRole('application')).toBeVisible();
  await window.getByRole('button', { name: 'Guardar foto' }).click();
  await expect(window).toHaveCount(0);
}

/** The photo is there and the browser could load it with the session. */
async function shown(where: Locator) {
  const img = where.locator('img[src^="/api/users/"]');
  await expect(img).toHaveAttribute('src', /\/api\/users\/[^/]+\/photo\?v=/);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
}

test('a person and an administrator add a photo and see it in the header and in the list', async ({ browser }) => {
  const admin = await loginAs(browser, ADMIN);
  const operator = await loginAs(browser, TARGET);
  const list = await bff(admin.page, 'bravik', 'GET', '/api/setup/users');
  const { users } = (await list.json()) as { users: { id: string; email: string }[] };
  const targetId = users.find((u) => u.email === TARGET.email)!.id;
  try {
    // Their own, from «Mi perfil»: the header changes without a reload.
    await admin.page.goto(tenantUrl('bravik', '/account'));
    await admin.page.getByRole('button', { name: /^(Agregar|Cambiar) foto$/ }).click();
    await upload(admin.page);
    await shown(accountMenuButton(admin.page));
    await admin.page.goto(tenantUrl('bravik', '/setup/administracion/users'));
    await shown(admin.page.locator('tr', { hasText: ADMIN.email }));

    // Another person's, from their page.
    await admin.page
      .locator('tr', { hasText: TARGET.email })
      .getByRole('button', { name: /^Abrir a / })
      .click();
    await admin.page.getByRole('button', { name: /^Cambiar foto de / }).click();
    await upload(admin.page);
    await shown(admin.page.locator('main [data-setup-panel]'));
    await admin.page.goto(tenantUrl('bravik', '/setup/administracion/users'));
    await shown(admin.page.locator('tr', { hasText: TARGET.email }));

    await operator.page.goto(tenantUrl('bravik', '/account'));
    await shown(accountMenuButton(operator.page));
  } finally {
    await bff(admin.page, 'bravik', 'DELETE', '/api/account/photo');
    await bff(admin.page, 'bravik', 'DELETE', `/api/setup/users/${targetId}/photo`);
    await operator.context.close();
    await admin.context.close();
  }
});
