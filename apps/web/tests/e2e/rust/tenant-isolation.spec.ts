import { test, expect } from '@playwright/test';
import { USERS, bff, createRecord, loginAs, tenantOrigin, tenantUrl, unique } from './support';

/**
 * One user, one tenant (S11): admin@example.test exists in acme AND globex with different data.
 * Rows of acme are invisible from globex by URL, API list and by replaying acme's session cookie.
 */
test.describe('tenant isolation', () => {
  test('a globex admin cannot reach acme data by URL, list or a replayed session', async ({ browser }) => {
    const acme = await loginAs(browser, USERS.acmeAdmin);
    const globex = await loginAs(browser, USERS.globexAdmin);
    try {
      // Same e-mail, two different identities.
      const meOf = async (page: typeof acme.page, slug: 'acme' | 'globex') => {
        const res = await bff(page, slug, 'GET', '/api/auth/me');
        expect(res.status()).toBe(200);
        return (await res.json()) as { user: { email: string; displayName: string } };
      };
      expect((await meOf(acme.page, 'acme')).user.displayName).toBe('Acme Admin');
      const globexMe = await meOf(globex.page, 'globex');
      expect(globexMe.user.email).toBe(USERS.acmeAdmin.email);
      expect(globexMe.user.displayName).toBe('Globex Admin');

      const name = unique('E2E Secreto de Acme');
      const secret = await createRecord(acme.page, 'acme', 'Customer', { Name: name });

      // Acme sees it; globex gets a 404 for the same id and its list does not contain it.
      const own = await bff(acme.page, 'acme', 'GET', `/api/objects/Customer/records/${secret.id}`);
      expect(own.status()).toBe(200);
      const foreign = await bff(globex.page, 'globex', 'GET', `/api/objects/Customer/records/${secret.id}`);
      expect(foreign.status()).toBe(404);
      const patch = await bff(globex.page, 'globex', 'PATCH', `/api/objects/Customer/records/${secret.id}`, {
        data: { Name: 'hijacked' },
      });
      expect(patch.status()).toBe(404);
      const list = await bff(
        globex.page,
        'globex',
        'GET',
        '/api/objects/Customer/records?legacy=offset&page=1&pageSize=100',
      );
      expect(list.status()).toBe(200);
      expect(JSON.stringify(await list.json())).not.toContain(name);

      // By URL in the browser: the detail page of globex does not render acme's record.
      await globex.page.goto(tenantUrl('globex', `/sellium/customers/${secret.id}`));
      await globex.page.waitForLoadState('load');
      await expect(globex.page.locator('[data-testid="entity-detail-header"]:visible')).toHaveCount(0);
      await expect(globex.page.getByText(name)).toHaveCount(0);

      // acme's record is untouched.
      const still = await bff(acme.page, 'acme', 'GET', `/api/objects/Customer/records/${secret.id}`);
      expect(((await still.json()) as { data: { Name: string } }).data.Name).toBe(name);

      // Replaying acme's session cookie against the globex host is refused by the backend.
      const sessionCookie = (await acme.context.cookies(tenantOrigin('acme'))).find(
        (c) => c.name === 'vantegrate_session',
      );
      expect(sessionCookie).toBeDefined();
      const thief = await browser.newContext();
      try {
        await thief.addCookies([
          {
            name: 'vantegrate_session',
            value: sessionCookie!.value,
            url: tenantOrigin('globex'),
          },
        ]);
        const replayed = await thief.request.get(tenantUrl('globex', '/api/objects/Customer/records?legacy=offset'));
        expect(replayed.ok()).toBe(false);
        const replayedMe = await thief.request.get(tenantUrl('globex', '/api/auth/me'));
        expect(replayedMe.ok()).toBe(false);
      } finally {
        await thief.close();
      }
    } finally {
      await acme.context.close();
      await globex.context.close();
    }
  });
});
