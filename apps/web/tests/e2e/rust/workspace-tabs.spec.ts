import { test, expect, type Page } from '@playwright/test';
import {
  USERS,
  accountMenuButton,
  LANDED_IN_APP,
  bff,
  login,
  loginAs,
  openLauncher,
  openSelliumApp,
  tabPill,
  tenantUrl,
} from './support';

/**
 * The workspace tab bar and the app launcher (bravik admin: Sellium with chat console,
 * customers, products, categories and orders). The tab store lives in localStorage
 * (`vantegrate:tabs:v2`) and is shared between the windows of one browser through a
 * BroadcastChannel; every test works in its own browser context.
 */

const STORAGE_KEY = 'vantegrate:tabs:v2';

const storedTabs = (page: Page) => page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);

/**
 * Waits until the app has opened its landing tab and persisted it. Right after the login
 * redirect the landing tab is opened (and written to the store) asynchronously, once the
 * navigation has loaded; a store seeded before that write is overwritten by it, and the reload
 * then reads the app's own store instead of the seeded one. The tests that seed the store call
 * this first so the seed is the last write before the reload.
 */
async function waitForTabStoreToSettle(page: Page): Promise<void> {
  await expect(page.getByRole('tab').first()).toBeVisible();
  await expect
    .poll(async () => {
      const raw = await storedTabs(page);
      return raw !== null && (JSON.parse(raw) as { tabs: unknown[] }).tabs.length > 0;
    })
    .toBe(true);
}

test.describe('routes around the shell', () => {
  test('a visitor without a session is sent to /login', async ({ page }) => {
    await page.goto(tenantUrl('bravik', '/sellium/customers'));
    await page.waitForURL('**/login');
  });

  test('the legacy /customers and /chat/inbox URLs redirect to the Sellium routes', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await page.goto(tenantUrl('bravik', '/customers'));
      await page.waitForURL(/\/sellium\/customers$/);
      await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();

      await page.goto(tenantUrl('bravik', '/chat/inbox'));
      await page.waitForURL(/\/sellium\/chat-console$/);
    } finally {
      await context.close();
    }
  });
});

test.describe('workspace tab bar', () => {
  test('there is no pinned Inicio tab: the first load lands in an app with only that app tab open', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await expect(tabPill(page, 'Inicio')).toHaveCount(0);
      await expect(page.locator('[data-tab-id="pinned-dashboard"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Esta página no se puede cerrar.' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('the launcher opens every tab of an app, a pill navigates, and a reload keeps them', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openSelliumApp(page);
      for (const label of ['Consola de chat', 'Clientes', 'Productos', 'Pedidos']) {
        await expect(tabPill(page, label)).toBeVisible();
      }

      await tabPill(page, 'Pedidos').click();
      await page.waitForURL(/\/sellium\/orders$/);
      await expect(page.getByRole('heading', { name: 'Pedidos' })).toBeVisible();

      await page.reload();
      for (const label of ['Consola de chat', 'Clientes', 'Productos', 'Pedidos']) {
        await expect(tabPill(page, label)).toBeVisible();
      }
      await expect(page.locator('[data-tab-id="pinned-dashboard"]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('Escape closes the app launcher', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const launcher = await openLauncher(page);
      await page.keyboard.press('Escape');
      await expect(launcher).toBeHidden();
    } finally {
      await context.close();
    }
  });

  test('closing a tab and pressing Ctrl+Shift+T reopens it', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openSelliumApp(page);
      await expect(tabPill(page, 'Productos')).toBeVisible();

      await page.getByRole('button', { name: 'Cerrar Productos', exact: true }).click();
      await expect(tabPill(page, 'Productos')).toHaveCount(0);

      await page.keyboard.press('Control+Shift+T');
      await expect(tabPill(page, 'Productos')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('pinning a tab persists across a reload and makes it non-closeable', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openSelliumApp(page);
      await tabPill(page, 'Productos').hover();
      await page.getByRole('button', { name: 'Fijar Productos', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Desfijar Productos', exact: true })).toBeVisible();

      await page.reload();
      await expect(page.getByRole('button', { name: 'Desfijar Productos', exact: true })).toBeVisible();
      // Productos is the only pinned tab: its close button is disabled.
      await expect(page.getByRole('button', { name: 'Esta página no se puede cerrar.' })).toHaveCount(1);
    } finally {
      await context.close();
    }
  });

  test('at the 25 tab cap the launcher shows the close-one modal, and closing one clears it', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const seeded = Array.from({ length: 25 }, (_, i) => ({
        id: `seed-${i}`,
        kind: 'route-resolved',
        appName: 'core',
        tabSlug: `seed-${i}`,
        componentKey: `Seed${i}Page`,
        label: `Seed ${i}`,
        pinned: false,
        openedAt: 1,
        lastAccessedAt: 1,
        membershipVersion: { counter: 1, actorId: 'e2e' },
      }));
      const shape = {
        schemaVersion: 'v2',
        tabs: seeded,
        activeTabId: 'seed-24',
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 2,
      };
      // Seeds the store once (the flag keeps later reloads from overwriting what the app writes).
      await context.addInitScript(
        ({ key, value }) => {
          if (window.sessionStorage.getItem('e2e-tabs-seeded')) return;
          window.localStorage.setItem(key, JSON.stringify(value));
          window.sessionStorage.setItem('e2e-tabs-seeded', '1');
        },
        { key: STORAGE_KEY, value: shape },
      );
      // Reload on a page that is not a workspace tab: reloading inside an app would track that
      // app's tab as the 26th and open the cap modal before the launcher is used.
      await page.goto(new URL('/account/password', page.url()).toString());
      await expect(tabPill(page, 'Seed 24')).toBeVisible();

      const launcher = await openLauncher(page);
      await launcher.getByTestId('app-launcher-tile').filter({ hasText: 'Sellium' }).click();
      const modal = page.getByTestId('cap-modal-backdrop');
      await expect(modal).toBeVisible();

      await modal.getByRole('button', { name: 'Cerrar Seed 0', exact: true }).click();
      await expect(modal).toBeHidden();
      await expect(tabPill(page, 'Seed 0')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('a stale store schema is discarded and no Inicio tab is seeded', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await waitForTabStoreToSettle(page);
      await page.evaluate((key) => {
        window.localStorage.setItem(
          key,
          JSON.stringify({ schemaVersion: 'v9', tabs: [{ id: 'ghost', label: 'Ghost' }], activeTabId: 'ghost' }),
        );
      }, STORAGE_KEY);
      await page.reload();

      await expect(tabPill(page, 'Ghost')).toHaveCount(0);
      await expect(tabPill(page, 'Inicio')).toHaveCount(0);
      await expect
        .poll(async () => {
          const raw = await storedTabs(page);
          return raw === null || (!raw.includes('ghost') && !raw.includes('pinned-dashboard'));
        })
        .toBe(true);
    } finally {
      await context.close();
    }
  });

  test('a store written by an older build drops the retired pinned Inicio and keeps the other tabs', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const tab = (id: string, appName: string, tabSlug: string, label: string, pinned: boolean) => ({
        id,
        kind: 'route-resolved',
        appName,
        tabSlug,
        componentKey: 'X',
        label,
        pinned,
        openedAt: 1,
        lastAccessedAt: 1,
        membershipVersion: { counter: 1, actorId: 'e2e' },
      });
      const shape = {
        schemaVersion: 'v2',
        tabs: [
          { ...tab('pinned-dashboard', 'core', 'dashboard', 'Inicio', true), kind: 'route-fixed' },
          tab('old-customers', 'sellium', 'customers', 'Clientes', false),
        ],
        activeTabId: 'pinned-dashboard',
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 2,
      };
      await waitForTabStoreToSettle(page);
      await page.evaluate(
        ({ key, value }) => window.localStorage.setItem(key, JSON.stringify(value)),
        { key: STORAGE_KEY, value: shape },
      );
      await page.reload();

      await expect(tabPill(page, 'Clientes')).toBeVisible();
      await expect(tabPill(page, 'Inicio')).toHaveCount(0);
      await expect(page.locator('[data-tab-id="pinned-dashboard"]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('two windows of one browser stay in sync: open and close propagate', async ({ browser }) => {
    const { context, page: a } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const b = await context.newPage();
      await b.goto(tenantUrl('bravik', '/inicio'));
      await b.waitForURL(LANDED_IN_APP);

      await openSelliumApp(a);
      await expect(tabPill(b, 'Clientes')).toBeVisible();

      await a.getByRole('button', { name: 'Cerrar Clientes', exact: true }).click();
      await expect(tabPill(a, 'Clientes')).toHaveCount(0);
      await expect(tabPill(b, 'Clientes')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe('session and the tab store', () => {
  test('logout wipes the tab store: the next session does not inherit the open tabs', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openSelliumApp(page);
      await expect(tabPill(page, 'Clientes')).toBeVisible();

      await accountMenuButton(page).click();
      await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
      await page.waitForURL('**/login');
      const raw = await storedTabs(page);
      expect(raw === null || !raw.includes('customers')).toBe(true);

      await login(page, USERS.bravikAdmin);
      await expect(tabPill(page, 'Clientes')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('an expired access token is refreshed transparently and the request is replayed', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await expect(accountMenuButton(page)).toBeVisible();
      // Only the access cookie is gone; the refresh cookie still holds the session.
      await context.clearCookies({ name: 'vantegrate_session' });
      const status = await page.evaluate(async () => (await fetch('/api/core/v1/navigation')).status);
      expect(status).toBe(200);
      expect((await context.cookies()).some((c) => c.name === 'vantegrate_session')).toBe(true);
      expect(LANDED_IN_APP(new URL(page.url()))).toBe(true);
      const me = await bff(page, 'bravik', 'GET', '/api/auth/me');
      expect(me.status()).toBe(200);
    } finally {
      await context.close();
    }
  });

  test('a session that cannot be refreshed clears the tab store and lands on /login', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openSelliumApp(page);
      await expect(tabPill(page, 'Clientes')).toBeVisible();

      // Both cookies gone: the next API call is a 401 whose refresh fails too.
      await context.clearCookies();
      await page.evaluate(() => {
        void fetch('/api/core/v1/navigation');
      });
      await page.waitForURL('**/login');
      const raw = await storedTabs(page);
      expect(raw === null || !raw.includes('customers')).toBe(true);
    } finally {
      await context.close();
    }
  });
});
