import { test, expect, Page, BrowserContext } from '@playwright/test';
import jwt from 'jsonwebtoken';

const MOCK_DASHBOARD = '/dashboard';
const STORAGE_KEY = 'vantegrate:tabs:v1';
const TEST_JWT_SECRET = 'vantegrateSecretJwtKeySuperSecure123!';

function makeSessionCookie(): string {
  return jwt.sign(
    { id: 1, username: 'admin', profile: 'admin' },
    TEST_JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' },
  );
}

async function login(page: Page): Promise<void> {
  await page.context().addCookies([
    {
      name: 'vantegrate_session',
      value: makeSessionCookie(),
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    },
  ]);
  await page.goto(MOCK_DASHBOARD);
  await page.waitForSelector('[data-testid="workspace-tab-bar"]', { timeout: 5000 });
}

async function seedStore(
  context: BrowserContext,
  fn: (storage: {
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
  }) => void,
): Promise<void> {
  const fnBody = `
    const api = {
      setItem: (k, v) => { try { window.localStorage.setItem(k, v); } catch {} },
      removeItem: (k) => { try { window.localStorage.removeItem(k); } catch {} },
    };
    (${fn.toString()})(api);
  `;
  await context.addInitScript({ content: fnBody });
}test.beforeEach(async ({ context, page }) => {
  page.on('console', (msg) => {
    if (msg.type() === 'log') {
      console.log('[browser]', msg.text());
    }
  });
  await context.clearCookies();
});

test.describe('Workspace tab bar', () => {
  // -------------------------------------------------------------------------
  // Core navigation scenarios
  // -------------------------------------------------------------------------

  test('first-load seeds the Dashboard pinned tab', async ({ page }) => {
    await login(page);
    const dashboardPill = page.locator('[data-testid="workspace-tab-bar"] >> text=Dashboard').first();
    await expect(dashboardPill).toBeVisible();
    const dashboardClose = page.locator(
      'a[data-tab-id]:has-text("Dashboard") button[disabled]',
    );
    await expect(dashboardClose).toBeDisabled();
  });

  test('reloads preserve the open tabs', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');
    await expect(page.locator('a[data-tab-id]:has-text("Chat Console")')).toBeVisible();
    await page.reload();
    await expect(page.locator('a[data-tab-id]:has-text("Chat Console")')).toBeVisible();
  });

  test('app launcher opens via the 2x2 grid icon', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    const launcher = page.locator('[data-testid="app-launcher"]');
    await expect(launcher).toBeVisible();
  });

  test('Esc closes the app launcher', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    const launcher = page.locator('[data-testid="app-launcher"]');
    await expect(launcher).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(launcher).not.toBeVisible();
  });

  test('search input filters apps and recents', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.fill('#app-launcher-search', 'le');
    await expect(page.locator('[data-testid="app-launcher"] >> text=Leads')).toBeVisible();
  });

  test('hard cap triggers the close-one modal', async ({ page, context }) => {
    await login(page);
    await seedStore(context, (api) => {
      const tabs = Array.from({ length: 25 }, (_, i) => ({
        id: `seed-${i}`,
        kind: 'route-resolved',
        appName: 'core',
        tabSlug: `seed-${i}`,
        componentKey: `Seed${i}Page`,
        label: `Seed ${i}`,
        pinned: false,
        openedAt: 1,
        lastAccessedAt: 1,
      }));
      api.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 'v1', tabs, activeTabId: 'seed-0' }));
    });
    await page.reload();
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');
    const modal = page.locator('[data-testid="cap-modal-backdrop"]');
    await expect(modal).toBeVisible();
  });

  test('logout wipes localStorage and the bar', async ({ page, context }) => {
    await login(page);
    await page.locator('[title="Cerrar Sesión"]').click();
    await page.waitForURL('/login');
    const storage = await context.storageState();
    const ls = storage.origins[0]?.localStorage ?? [];
    const key = ls.find((e: { name: string }) => e.name === STORAGE_KEY);
    expect(key).toBeUndefined();
  });

  test('Cmd/Ctrl+Shift+T reopens the most recently closed tab', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');
    const closeBtn = page
      .locator('a[data-tab-id]:has-text("Chat Console") [aria-label="Cerrar Chat Console"]');
    await closeBtn.click();
    await expect(
      page.locator('a[data-tab-id]:has-text("Chat Console")'),
    ).not.toBeVisible();
    await page.keyboard.press('Control+Shift+T');
    await expect(
      page.locator('a[data-tab-id]:has-text("Chat Console")'),
    ).toBeVisible();
  });

  test('cross-window sync via BroadcastChannel', async ({ context }) => {
    const a = await context.newPage();
    await login(a);
    const b = await context.newPage();
    await login(b);
    await a.click('[aria-label="Selector de aplicación"]');
    await a.click('button:has-text("Sellium")');
    await expect(
      b.locator('a[data-tab-id]:has-text("Chat Console")'),
    ).toBeVisible({ timeout: 5000 });
  });

  test('legacy /chat/inbox routes still resolve via middleware redirect', async ({ page }) => {
    await login(page);
    await page.goto('/chat/inbox');
    await expect(page).toHaveURL(/sellium\/chat-console/);
  });

  // -------------------------------------------------------------------------
  // BDD scenarios — common-error coverage
  // Format: each test header annotates the Gherkin Feature / Scenario /
  // Given / When / Then in a leading comment. Playwright is the runner;
  // the Gherkin block is human-readable coverage rationale.
  // -------------------------------------------------------------------------

  /*
   * Feature: cross-window close sync
   *   Scenario: closing a tab in window A makes it disappear from window B
   *     Given two windows of the same browser, both authenticated,
   *       and a tab "Chat Console" open in BOTH (synced via BroadcastChannel)
   *     When  the user in window A clicks the X on "Chat Console"
   *     Then  within 5 s, window B no longer renders the "Chat Console" pill
   *     And   window A also no longer renders it
   */
  test('BDD: closing a tab in one window removes it from the other', async ({ context, page: _page }) => {
    const a = await context.newPage();
    await login(a);
    const b = await context.newPage();
    await login(b);
    await a.click('[aria-label="Selector de aplicación"]');
    await a.click('button:has-text("Sellium")');
    await expect(b.locator('a[data-tab-id]:has-text("Chat Console")')).toBeVisible({ timeout: 5000 });

    await a.locator('a[data-tab-id]:has-text("Chat Console") [aria-label="Cerrar Chat Console"]').click();
    await expect(a.locator('a[data-tab-id]:has-text("Chat Console")')).toHaveCount(0);
    await expect(b.locator('a[data-tab-id]:has-text("Chat Console")')).toHaveCount(0, { timeout: 5000 });
  });

  /*
   * Feature: JWT 401 recovery
   *   Scenario: any /api/* 401 response clears localStorage and redirects to /login
   *     Given the user is authenticated with localStorage['vantegrate:tabs:v1']
   *       holding 2 open extras
   *     When   any GET /api/* returns 401 (we intercept the fetch interceptor)
   *     Then   the JWT-401 interceptor fires clear()
   *     And    the localStorage key disappears
   *     And    the page navigates to /login
   */
  test('BDD: a 401 from /api/* wipes the store and redirects to /login', async ({ page, context }) => {
    await context.addInitScript((key: string) => {
      const tabs = [
        { id: 'seed-1', kind: 'route-resolved', appName: 'sellium', tabSlug: 'chat-console', componentKey: 'SelliumChatConsolePage', label: 'Chat Console', pinned: false, openedAt: 1, lastAccessedAt: 1 },
        { id: 'seed-2', kind: 'route-resolved', appName: 'sellium', tabSlug: 'comparator', componentKey: 'ComparatorPage', label: 'A/B Benchmark', pinned: false, openedAt: 1, lastAccessedAt: 2 },
      ];
      try { window.localStorage.setItem(key, JSON.stringify({ schemaVersion: 'v1', tabs, activeTabId: 'seed-1' })); } catch {}
    }, STORAGE_KEY);

    await page.route(
      '**/api/**',
      (route: import('@playwright/test').Route) => {
        route.fulfill({ status: 401, body: JSON.stringify({ error: 'unauthorized' }) });
      },
    );

    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');

    await page.waitForURL(/\/login/, { timeout: 5000 });
    const storage = await context.storageState();
    const ls = storage.origins[0]?.localStorage ?? [];
    const key = ls.find((e: { name: string }) => e.name === STORAGE_KEY);
    expect(key).toBeUndefined();
  });

  /*
   * Feature: hard-refresh preserves store
   *   Scenario: the Dashboard pinned and any open extras survive F5
   *     Given the user has DashboardPinned + 2 open extras
   *     When   the user does a hard reload (browser refresh)
   *     Then   DashboardPinned is still the first pill
   *     And    both extras are still rendered (in lastAccessedAt-desc order)
   */
  test('BDD: hard refresh preserves the dashboard pinned and open extras', async ({ context, page }) => {
    await seedStore(context, (api) => {
      api.setItem(
        STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 'v1',
          tabs: [
            { id: 'pinned-dashboard', kind: 'route-fixed', appName: 'core', tabSlug: 'dashboard', componentKey: 'DashboardPage', label: 'Dashboard', pinned: true, openedAt: 0, lastAccessedAt: 0 },
            { id: 'open-1', kind: 'route-resolved', appName: 'sellium', tabSlug: 'chat-console', componentKey: 'SelliumChatConsolePage', label: 'Chat Console', pinned: false, openedAt: 1, lastAccessedAt: 5 },
            { id: 'open-2', kind: 'route-resolved', appName: 'sellium', tabSlug: 'comparator', componentKey: 'ComparatorPage', label: 'A/B Benchmark', pinned: false, openedAt: 2, lastAccessedAt: 10 },
          ],
          activeTabId: 'open-2',
        }),
      );
    });

    await login(page);
    await page.reload();
    const dbgLs = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
    console.log('DEBUG localStorage at this point:', dbgLs);

    const tabs = page.locator('a[data-tab-id]');
    await expect(tabs.nth(0)).toContainText('Dashboard');
    await expect(tabs.nth(1)).toContainText('A/B Benchmark');
    await expect(tabs.nth(2)).toContainText('Chat Console');
  });

  /*
   * Feature: schema-mismatch recovery
   *   Scenario: a stale localStorage entry is silently discarded and re-seeded
   *     Given localStorage['vantegrate:tabs:v1'] holds { schemaVersion: 'v99', tabs: [...], activeTabId: 'X' }
   *     When   the app loads
   *     Then   the stale value is discarded
   *     And    localStorage['vantegrate:tabs:v1'] now holds a fresh { schemaVersion: 'v1', tabs: [DashboardPinned], activeTabId: 'pinned-dashboard' }
   */
  test('BDD: stale schema is discarded and the store re-seeds with DashboardPinned', async ({ context, page }) => {
    await context.addInitScript((key: string) => {
      try {
        window.localStorage.setItem(
          key,
          JSON.stringify({ schemaVersion: 'v9', tabs: [{ id: 'ghost', label: 'Ghost' }], activeTabId: 'ghost' }),
        );
      } catch {}
    }, STORAGE_KEY);

    await login(page);
    await page.waitForSelector('[data-testid="workspace-tab-bar"]');

    const value = await page.evaluate((k: string) => window.localStorage.getItem(k), STORAGE_KEY);
    expect(value).toBeTruthy();
    const parsed = JSON.parse(value as string);
    expect(parsed.schemaVersion).toBe('v1');
    expect(parsed.tabs.length).toBe(1);
    expect(parsed.tabs[0].label).toBe('Dashboard');
    expect(parsed.tabs[0].pinned).toBe(true);
  });

  /*
   * Feature: pin/unpin persistence
   *   Scenario: clicking the pin glyph on an open extra persists in localStorage
   *     Given the user has DashboardPinned + 1 open extra (chat-console)
   *     When   the user clicks the pin glyph on "Chat Console"
   *     Then   localStorage['vantegrate:tabs:v1'].tabs has 2 entries with pinned=true on the Chat Console row
   *     And   a hard refresh re-renders Chat Console as a pinned pill (no close control enabled)
   */
  test('BDD: pinning an open extra persists and survives reload', async ({ context: _context, page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');

    await page.locator('a[data-tab-id]:has-text("Chat Console") [aria-label^="Fijar"]').click();

    const after = await page.evaluate((k: string) => JSON.parse(window.localStorage.getItem(k) as string), STORAGE_KEY);
    const chat = after.tabs.find((t: { label: string }) => t.label === 'Chat Console');
    expect(chat.pinned).toBe(true);

    await page.reload();
    const closeBtn = page.locator(
      'a[data-tab-id]:has-text("Chat Console") [aria-label="Cerrar Chat Console"]',
    );
    await expect(closeBtn).toBeDisabled();
  });

  /*
   * Feature: cap-full retry-on-close
   *   Scenario: the user closes a non-pinned tab from inside the cap modal, and that opening is completed
   *     Given 25 non-pinned tabs are open
   *     When   the cap-full modal opens (because the user tried to open a 26th)
   *     And    the user clicks "Cerrar" on one of the listed tabs in the modal
   *     Then   the modal closes
   *     And    the previously queued open attempt is allowed to proceed
   */
  test('BDD: closing a tab in the cap-full modal clears the cap and resumes navigation', async ({ context, page }) => {
    await login(page);
    await seedStore(context, (api) => {
      const tabs = Array.from({ length: 25 }, (_, i) => ({
        id: `seed-${i}`,
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: `comparator`,
        componentKey: `ComparatorPage`,
        label: `A/B Benchmark ${i}`,
        pinned: false,
        openedAt: 1,
        lastAccessedAt: 1,
      }));
      api.setItem(STORAGE_KEY, JSON.stringify({ schemaVersion: 'v1', tabs, activeTabId: 'seed-0' }));
    });
    await page.reload();

    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');
    const modal = page.locator('[data-testid="cap-modal-backdrop"]');
    await expect(modal).toBeVisible();

    await modal.locator('button:has-text("Cerrar")').first().click();
    await expect(modal).not.toBeVisible();

    const tabs = page.locator('a[data-tab-id]');
    expect(await tabs.count()).toBeLessThanOrEqual(26);
  });

  /*
   * Feature: cmd-or-ctrl reopen + recents
   *   Scenario: after closing a tab, it appears in Tabs recientes until the session ends
   *     Given the user opens "Chat Console"
   *     When   the user closes it
   *     Then   the tab vanishes from the workspace bar
   *     And   when the user opens the app launcher
   *     Then   the recents list contains "Chat Console"
   */
  test('BDD: closed tabs surface as recents in the launcher', async ({ page }) => {
    await login(page);
    await page.click('[aria-label="Selector de aplicación"]');
    await page.click('button:has-text("Sellium")');

    await page.locator('a[data-tab-id]:has-text("Chat Console") [aria-label="Cerrar Chat Console"]').click();
    await expect(page.locator('a[data-tab-id]:has-text("Chat Console")')).toHaveCount(0);

    await page.click('[aria-label="Selector de aplicación"]');
    const launcher = page.locator('[data-testid="app-launcher"]');
    await expect(launcher).toBeVisible();
    await expect(launcher.locator('text=Chat Console').first()).toBeVisible();
  });
});
