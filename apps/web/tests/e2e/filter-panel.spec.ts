// @ts-check
import { test, expect, type Locator, type Page } from '@playwright/test';
import jwt from 'jsonwebtoken';

// ---------------------------------------------------------------------------
// filter-panel.spec.ts — BDD scenarios for the Salesforce-style filter panel.
//
// Written as Given / When / Then scenarios (same style as
// workspace-tab-bar.spec.ts). Runnable with:
//
//   PLAYWRIGHT_BASE_URL=http://localhost:3003 npm run test:e2e:filters
//
// Skips gracefully when the backend is down (matches list-controls.spec.ts).
// ---------------------------------------------------------------------------

const BACKEND = process.env.BACK_URL ?? 'http://localhost:3001';
const TEST_JWT_SECRET = 'vantegrateSecretJwtKeySuperSecure123!';

function makeSessionCookie(): string {
  return jwt.sign(
    { id: 1, username: 'admin', profile: 'admin' },
    TEST_JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' },
  );
}

/** Active workspace panel — scopes locators away from kept/duplicate surfaces. */
function panel(page: Page): Locator {
  return page.locator('#workspace-tab-panel');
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
}

async function openCustomersList(page: Page): Promise<void> {
  await login(page);
  await page.goto('/sellium/customers');
  // Match list-controls: wait for table OR empty, not the wrapper `entity-list`
  // (wrapper + table would violate Playwright strict mode).
  await expect(
    panel(page).locator(
      '[data-testid="entity-list-table"], [data-testid="entity-list-empty"]',
    ),
  ).toBeVisible({ timeout: 15_000 });
}

async function openEmptyPanel(page: Page): Promise<void> {
  const trigger = panel(page).getByTestId('filter-panel-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByTestId('filter-panel')).toBeVisible();
}

async function addCriterion(page: Page): Promise<void> {
  await page.getByTestId('filter-panel-add').click();
}

test.describe('Filter panel — BDD', () => {
  test.beforeAll(async ({ request }) => {
    try {
      const res = await request.get(`${BACKEND}/api/health`, { timeout: 5_000 });
      if (!res.ok()) throw new Error('backend not healthy');
    } catch {
      test.skip(true, 'Backend unreachable — skipping filter-panel e2e');
    }
  });

  /**
   * Scenario: Aplicar commits a text "contiene" filter
   *   Given the customers list is open
   *   And   the filter panel has one Nombre/contiene criterion with value "Sur"
   *   When  the operator clicks Aplicar
   *   Then  the URL contains filter[Name__like]=%Sur%
   *   And   the active-filter chip shows the criterion
   *   And   the panel closes
   */
  test('BDD: Aplicar writes filter[Name__like]=%Sur% and closes the panel', async ({
    page,
  }) => {
    await openCustomersList(page);
    await openEmptyPanel(page);
    await addCriterion(page);

    const value = page.getByLabel(/^Valor de Nombre/);
    await value.fill('Sur');
    await page.getByTestId('filter-panel-apply').click();

    await page.waitForURL(/Name__like/, { timeout: 5_000 });
    expect(decodeURIComponent(page.url())).toMatch(/filter\[Name__like\]=%Sur%/);
    await expect(page.getByTestId('filter-panel')).toHaveCount(0);
    await expect(panel(page).getByTestId('entity-list-active-filters')).toContainText(
      /Nombre/,
    );
    await expect(panel(page).getByTestId('entity-list-active-filters')).toContainText(
      /Sur/,
    );
  });

  /**
   * Scenario: Enter in the value input also applies
   *   Given a draft Nombre/contiene criterion with value "Norte"
   *   When  the operator presses Enter in the value field
   *   Then  the URL contains filter[Name__like]=%Norte%
   */
  test('BDD: Enter in the value field applies the draft filter', async ({ page }) => {
    await openCustomersList(page);
    await openEmptyPanel(page);
    await addCriterion(page);

    const value = page.getByLabel(/^Valor de Nombre/);
    await value.fill('Norte');
    await value.press('Enter');

    await page.waitForURL(/Name__like/, { timeout: 5_000 });
    expect(decodeURIComponent(page.url())).toMatch(/filter\[Name__like\]=%Norte%/);
  });

  /**
   * Scenario: Escape discards an unapplied draft
   *   Given a draft criterion with a value typed in
   *   When  the operator presses Escape
   *   Then  the panel closes
   *   And   the URL has no filter[…] params
   */
  test('BDD: Escape discards the draft without writing the URL', async ({ page }) => {
    await openCustomersList(page);
    await openEmptyPanel(page);
    await addCriterion(page);

    await page.getByLabel(/^Valor de Nombre/).fill('no-debe-quedar');
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('filter-panel')).toHaveCount(0);
    expect(page.url()).not.toMatch(/filter\[/);
  });

  /**
   * Scenario: picklist equality uses a bare filter key (eq is implicit)
   *   Given a draft Estado / es igual a / activo criterion
   *   When  the operator clicks Aplicar
   *   Then  the URL contains filter[status]=activo
   *   And   the URL does not contain filter[status__eq]
   */
  test('BDD: picklist "es igual a" writes bare filter[status]=activo', async ({
    page,
  }) => {
    await openCustomersList(page);
    await openEmptyPanel(page);
    await addCriterion(page);

    await page.getByLabel(/^Campo de la condición/).selectOption('status');
    await page.getByLabel(/^Operador de Estado/).selectOption('__eq');
    await page.getByLabel(/^Valor de Estado/).selectOption('activo');
    await page.getByTestId('filter-panel-apply').click();

    await page.waitForURL(/filter/, { timeout: 5_000 });
    const url = decodeURIComponent(page.url());
    expect(url).toContain('filter[status]=activo');
    expect(url).not.toContain('filter[status__eq]');
  });

  /**
   * Scenario: incomplete criterion is announced and never reaches the URL
   *   Given a draft criterion with an empty value
   *   When  the operator clicks Aplicar
   *   Then  a status message warns about the incomplete condition
   *   And   the URL has no filter[…] params (or drops the incomplete one)
   */
  test('BDD: incomplete criterion does not write a filter to the URL', async ({
    page,
  }) => {
    await openCustomersList(page);
    await openEmptyPanel(page);
    await addCriterion(page);

    await expect(page.getByRole('status')).toContainText(/sin completar/i);
    await page.getByTestId('filter-panel-apply').click();

    // Panel may close with an empty commit; either way no filter key lands.
    await page.waitForTimeout(400);
    expect(page.url()).not.toMatch(/filter\[/);
  });

  /**
   * Scenario: Limpiar todo clears filters and search
   *   Given the URL has a filter and a search query
   *   When  the operator clicks Limpiar todo
   *   Then  both filter[…] and q= are gone from the URL
   */
  test('BDD: Limpiar todo drops filters and search from the URL', async ({ page }) => {
    await login(page);
    await page.goto('/sellium/customers?filter[status]=activo&q=hola');
    await expect(panel(page).getByTestId('entity-list-active-filters')).toBeVisible({
      timeout: 15_000,
    });

    await panel(page).getByTestId('entity-list-clear-filters').click();
    await page.waitForTimeout(400);

    expect(page.url()).not.toMatch(/filter\[/);
    expect(page.url()).not.toMatch(/[?&]q=/);
  });

  /**
   * Scenario: removing one chip keeps the other filter
   *   Given two active filters in the URL
   *   When  the operator removes the first chip
   *   Then  only the second filter remains
   */
  test('BDD: removing one chip keeps the remaining filter', async ({ page }) => {
    await login(page);
    await page.goto(
      '/sellium/customers?filter[status]=activo&filter[Name__like]=%25Sur%25',
    );
    await expect(panel(page).getByTestId('entity-list-active-filters')).toBeVisible({
      timeout: 15_000,
    });

    const chips = panel(page)
      .getByTestId('entity-list-active-filters')
      .locator('button');
    // First removable chip (not "Limpiar todo")
    const filterChips = chips.filter({ hasNotText: /Limpiar/i });
    await expect(filterChips.first()).toBeVisible();
    await filterChips.first().click();
    await page.waitForTimeout(500);

    const url = decodeURIComponent(page.url());
    // Exactly one of the two original filters should remain.
    const hasStatus = url.includes('filter[status]=activo');
    const hasName = /filter\[Name__like\]=/.test(url);
    expect(Number(hasStatus) + Number(hasName)).toBe(1);
  });

  /**
   * Scenario: funnel badge counts active criteria
   *   Given one active filter in the URL
   *   Then  the funnel trigger exposes a badge with "1"
   */
  test('BDD: funnel badge shows the active criteria count', async ({ page }) => {
    await login(page);
    await page.goto('/sellium/customers?filter[status]=activo');
    await expect(panel(page).getByTestId('filter-panel-trigger')).toBeVisible({
      timeout: 15_000,
    });
    await expect(panel(page).getByTestId('filter-panel-badge')).toHaveText('1');
  });
});
