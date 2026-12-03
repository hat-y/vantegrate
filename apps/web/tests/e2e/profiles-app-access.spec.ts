import { test, expect, type Page } from '@playwright/test';

/**
 * Profiles → App access: hide Sellium for viewer, keep Arconte.
 * Admin stays untouched. Restores viewer app.* grants after the run.
 */

const PASSWORD = process.env.E2E_PASSWORD ?? 'Bravik2025!';

type RoleUser = 'admin' | 'operator' | 'viewer';

async function login(page: Page, username: RoleUser): Promise<void> {
  await page.goto('/login');
  await page.getByPlaceholder('ej. admin').fill(username);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.includes('/login'), {
    timeout: 20_000,
  });
}

async function roleGrantKeys(page: Page, role: RoleUser): Promise<string[]> {
  const res = await page.request.get(
    `/api/setup/roles/${encodeURIComponent(role)}/permissions`,
  );
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as {
    role?: { grants?: Array<{ permissionKey?: unknown }> };
  };
  const list = body.role?.grants ?? [];
  return list
    .map((g) => g.permissionKey)
    .filter((key): key is string => typeof key === 'string');
}

async function restoreAppGrants(
  page: Page,
  role: RoleUser,
  before: readonly string[],
): Promise<void> {
  const after = await roleGrantKeys(page, role);
  const owned = new Set(
    [...before, ...after].filter((key) => key.startsWith('app.')),
  );
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const grants = [...owned]
    .map((permissionKey) => {
      const want = beforeSet.has(permissionKey);
      const have = afterSet.has(permissionKey);
      if (want && !have) return { permissionKey, effect: 'allow' as const };
      if (!want && have) return { permissionKey, effect: 'deny' as const };
      return null;
    })
    .filter((g): g is { permissionKey: string; effect: 'allow' | 'deny' } =>
      Boolean(g),
    );
  if (grants.length === 0) return;
  const res = await page.request.put(
    `/api/setup/roles/${encodeURIComponent(role)}/permissions`,
    { data: { grants } },
  );
  expect(res.ok(), await res.text()).toBeTruthy();
}

async function openLauncher(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Selector de aplicación' }).click();
  await expect(page.getByTestId('app-launcher')).toBeVisible({ timeout: 10_000 });
}

function launcherTile(page: Page, appName: string) {
  return page.locator(
    `[data-testid="app-launcher-tile"][data-app-name="${appName}"]`,
  );
}

test.describe.configure({ mode: 'serial' });

test.describe('Profiles — hide Sellium', () => {
  test('viewer loses Sellium in the launcher; Arconte and admin stay', async ({
    page,
    browser,
  }) => {
    await login(page, 'admin');
    const beforeViewer = await roleGrantKeys(page, 'viewer');

    try {
      await page.goto('/setup/administracion/profiles?key=viewer');
      await expect(page.getByRole('heading', { name: 'Visor' })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByLabel('Acceso a Sellium')).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByLabel('Acceso a Arconte')).toBeVisible();

      await page.getByRole('button', { name: 'Editar' }).click();
      const sellium = page.getByLabel('Acceso a Sellium');
      if (await sellium.isChecked()) {
        await sellium.uncheck();
      }
      const arconte = page.getByLabel('Acceso a Arconte');
      if (!(await arconte.isChecked())) {
        await arconte.check();
      }
      await page.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByText('Perfil actualizado.')).toBeVisible({
        timeout: 15_000,
      });

      const afterSave = await roleGrantKeys(page, 'viewer');
      expect(afterSave).toEqual(
        expect.arrayContaining([
          'app.sellium:hidden',
          'app.arconte:available',
        ]),
      );
      expect(afterSave).not.toContain('app.sellium:available');

      await openLauncher(page);
      await expect(launcherTile(page, 'sellium')).toBeVisible();
      await expect(launcherTile(page, 'arconte')).toBeVisible();

      const viewerCtx = await browser.newContext();
      const viewerPage = await viewerCtx.newPage();
      try {
        await login(viewerPage, 'viewer');
        const me = await viewerPage.request.get('/api/auth/me');
        expect(me.ok(), await me.text()).toBeTruthy();
        const meBody = (await me.json()) as {
          user?: { permissions?: unknown };
        };
        const perms = Array.isArray(meBody.user?.permissions)
          ? meBody.user.permissions.filter(
              (key): key is string => typeof key === 'string',
            )
          : [];
        expect(perms).toContain('app.sellium:hidden');
        expect(perms).toContain('app.arconte:available');

        await viewerPage.goto('/dashboard');
        await openLauncher(viewerPage);
        await expect(launcherTile(viewerPage, 'sellium')).toHaveCount(0);
        await expect(launcherTile(viewerPage, 'arconte')).toBeVisible();

        await viewerPage.goto('/sellium/customers');
        await expect(viewerPage).toHaveURL(/\/acceso-denegado/, {
          timeout: 20_000,
        });
        await expect(
          viewerPage.getByRole('heading', { name: 'No tenés acceso' }),
        ).toBeVisible();
        await expect(viewerPage.getByText(/Sellium/)).toBeVisible();

        const blocked = await viewerPage.request.get(
          '/api/objects/Customer/records',
        );
        expect(blocked.status()).toBe(403);
        const blockedBody = (await blocked.json()) as { code?: string };
        expect(blockedBody.code).toBe('APP_DENIED');

        await viewerPage.goto('/arconte/process');
        await expect(viewerPage).not.toHaveURL(/acceso-denegado/);
        await expect(viewerPage.getByText(/Procesar/i).first()).toBeVisible({
          timeout: 20_000,
        });
      } finally {
        await viewerCtx.close();
      }
    } finally {
      await restoreAppGrants(page, 'viewer', beforeViewer);
    }
  });
});
