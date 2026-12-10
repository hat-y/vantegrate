import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { USERS, bff, loginAs, openLauncher, tenantUrl } from './support';

/**
 * Dynamic navigation (S32 "Core, en el Setup existente"): an admin creates a custom object, adds an
 * object tab to the Sellium app through the Setup navigation API, and the launcher shows it and
 * opens the generic entity screen. Disabling the tab takes it out of the launcher again.
 */
test.describe('dynamic navigation', () => {
  test('a new object tab shows in the launcher, opens its entity screen and disappears when disabled', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAdmin);
    try {
      const hex = randomUUID().slice(0, 8);
      const label = `Tickets ${hex}`;
      const slug = `tickets-${hex}`;

      const object = await bff(page, 'acme', 'POST', '/api/admin/custom-objects/objects', {
        apiName: `Ticket${hex}`,
        label: `Ticket ${hex}`,
        pluralLabel: label,
      });
      expect(object.status(), await object.text()).toBe(201);
      const stored = ((await object.json()) as { apiName: string }).apiName;
      expect(stored).toBe(`Ticket${hex}__c`);

      const tab = await bff(page, 'acme', 'POST', '/api/setup/navigation/apps/sellium/tabs', {
        slug,
        label,
        objectApiName: stored,
      });
      expect(tab.status(), await tab.text()).toBe(201);

      // The shell reads the navigation on load: the launcher lists the new tab...
      await page.goto(tenantUrl('acme', '/dashboard'));
      const launcher = await openLauncher(page);
      const tabs = launcher.getByTestId('app-launcher-tabs');
      await expect(tabs.getByRole('button', { name: label })).toBeVisible();

      // ...and picking it opens the entity screen of the custom object.
      await tabs.getByRole('button', { name: label }).click();
      await page.waitForURL(tenantUrl('acme', `/sellium/${slug}`));
      await expect(page.locator('[data-testid="entity-screen"]:visible')).toBeVisible();
      await expect(page.getByRole('heading', { name: label })).toBeVisible();

      // Disabling the tab removes it from the launcher.
      const disabled = await bff(page, 'acme', 'PATCH', `/api/setup/navigation/apps/sellium/tabs/${slug}`, {
        isActive: false,
      });
      expect(disabled.status(), await disabled.text()).toBe(200);
      await page.goto(tenantUrl('acme', '/dashboard'));
      const again = await openLauncher(page);
      await expect(again.getByTestId('app-launcher-tabs')).toBeVisible();
      await expect(again.getByTestId('app-launcher-tabs').getByRole('button', { name: label })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('the agent never sees a tab it has no grant for, even when it exists', async ({ browser }) => {
    // The object tab above grants access to the admin only (grant_object_access); a user without
    // object read never gets the tab from the navigation API (fail-closed, default deny).
    const admin = await loginAs(browser, USERS.acmeAdmin);
    const agent = await loginAs(browser, USERS.acmeAgent);
    try {
      const hex = randomUUID().slice(0, 8);
      const label = `Privado ${hex}`;
      const slug = `privado-${hex}`;
      const object = await bff(admin.page, 'acme', 'POST', '/api/admin/custom-objects/objects', {
        apiName: `Privado${hex}`,
        label: `Privado ${hex}`,
        pluralLabel: label,
      });
      expect(object.status(), await object.text()).toBe(201);
      const stored = ((await object.json()) as { apiName: string }).apiName;
      const tab = await bff(admin.page, 'acme', 'POST', '/api/setup/navigation/apps/sellium/tabs', {
        slug,
        label,
        objectApiName: stored,
      });
      expect(tab.status(), await tab.text()).toBe(201);

      await agent.page.goto(tenantUrl('acme', '/dashboard'));
      const launcher = await openLauncher(agent.page);
      await expect(launcher.getByTestId('app-launcher-tabs').getByRole('button', { name: 'Clientes' })).toBeVisible();
      await expect(launcher).not.toContainText(label);

      const nav = await bff(agent.page, 'acme', 'GET', '/api/navigation');
      expect(nav.status()).toBe(200);
      expect(JSON.stringify(await nav.json())).not.toContain(slug);
    } finally {
      await admin.context.close();
      await agent.context.close();
    }
  });
});
