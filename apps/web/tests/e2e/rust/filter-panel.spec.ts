import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { USERS, activePanel, createRecord, loginAs, tenantUrl } from './support';

/**
 * The Salesforce-style filter panel of the Clientes list (bravik-tool admin), end to end: what the
 * panel writes to the URL, and which rows the Rust list answers for it. Each test creates its own
 * customers under a unique tag, so nothing depends on what other tests left behind.
 */

const decoded = (page: Page): string => decodeURIComponent(page.url());

function panel(page: Page) {
  return activePanel(page, 'Clientes');
}

async function openCustomers(page: Page, query = ''): Promise<void> {
  await page.goto(tenantUrl('bravik-tool', `/sellium/customers${query}`));
  await expect(panel(page).getByTestId('filter-panel-trigger')).toBeVisible();
}

async function openFilterPanel(page: Page): Promise<void> {
  await panel(page).getByTestId('filter-panel-trigger').click();
  await expect(page.getByTestId('filter-panel')).toBeVisible();
}

async function addCriterion(page: Page): Promise<void> {
  await page.getByTestId('filter-panel-add').click();
}

function tag(): string {
  return randomUUID().slice(0, 8);
}

test.describe('filter panel', () => {
  test('Aplicar writes filter[Name__like]=%tag% and narrows the list to the matching rows', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const t = tag();
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Cliente ${t}-sur` });
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Cliente ${t}-norte` });

      await openCustomers(page);
      await openFilterPanel(page);
      await addCriterion(page);
      await page.getByLabel(/^Valor de Nombre/).fill(`${t}-sur`);
      await page.getByTestId('filter-panel-apply').click();

      await page.waitForURL(/Name__like/);
      expect(decoded(page)).toContain(`filter[Name__like]=%${t}-sur%`);
      await expect(page.getByTestId('filter-panel')).toHaveCount(0);
      const chips = panel(page).getByTestId('entity-list-active-filters');
      await expect(chips).toContainText('Nombre');
      await expect(chips).toContainText(`${t}-sur`);
      await expect(panel(page).getByText(`Cliente ${t}-sur`)).toBeVisible();
      await expect(panel(page).getByText(`Cliente ${t}-norte`)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('Enter in the value field applies the draft filter', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const t = tag();
      await openCustomers(page);
      await openFilterPanel(page);
      await addCriterion(page);
      const value = page.getByLabel(/^Valor de Nombre/);
      await value.fill(`${t}-norte`);
      await value.press('Enter');

      await page.waitForURL(/Name__like/);
      expect(decoded(page)).toContain(`filter[Name__like]=%${t}-norte%`);
      await expect(page.getByTestId('filter-panel')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('Escape discards the draft without touching the URL', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page);
      await openFilterPanel(page);
      await addCriterion(page);
      await page.getByLabel(/^Valor de Nombre/).fill('no-debe-quedar');
      await page.keyboard.press('Escape');

      await expect(page.getByTestId('filter-panel')).toHaveCount(0);
      expect(page.url()).not.toMatch(/filter/);
      await expect(panel(page).getByTestId('filter-panel-badge')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('picklist "es igual a" writes the bare filter[status]=inactivo and filters the rows', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const t = tag();
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Cliente ${t}-activo`, status: 'activo' });
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Cliente ${t}-inactivo`, status: 'inactivo' });

      await openCustomers(page);
      await openFilterPanel(page);
      await addCriterion(page);
      await page.getByLabel(/^Campo de la condición/).selectOption('status');
      await page.getByLabel(/^Operador de Estado/).selectOption('__eq');
      await page.getByLabel(/^Valor de Estado/).selectOption('inactivo');
      await page.getByTestId('filter-panel-apply').click();

      await page.waitForURL(/filter/);
      const url = decoded(page);
      expect(url).toContain('filter[status]=inactivo');
      expect(url).not.toContain('filter[status__eq]');
      await expect(panel(page).getByText(`Cliente ${t}-inactivo`)).toBeVisible();
      await expect(panel(page).getByText(`Cliente ${t}-activo`)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('an incomplete criterion is announced and never reaches the URL', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page);
      await openFilterPanel(page);
      await addCriterion(page);

      await expect(page.getByRole('status').filter({ hasText: /sin completar/i })).toBeVisible();
      await page.getByTestId('filter-panel-apply').click();

      // The empty commit closes the panel; no filter key lands in the URL.
      await expect(page.getByTestId('filter-panel')).toHaveCount(0);
      expect(page.url()).not.toMatch(/filter/);
    } finally {
      await context.close();
    }
  });

  test('Limpiar todo drops filters and search from the URL', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page, '?filter[status]=activo&q=hola');
      const chips = panel(page).getByTestId('entity-list-active-filters');
      await expect(chips).toBeVisible();

      await panel(page).getByTestId('entity-list-clear-filters').click();
      await expect(chips).toHaveCount(0);
      expect(decoded(page)).not.toMatch(/filter\[/);
      expect(decoded(page)).not.toMatch(/[?&]q=/);
    } finally {
      await context.close();
    }
  });

  test('removing one chip keeps the other filter', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page, '?filter[status]=activo&filter[Name__like]=%25Sur%25');
      const chips = panel(page).getByTestId('entity-list-active-filters');
      await expect(chips).toBeVisible();
      await expect(chips.getByRole('button', { name: /^Quitar / })).toHaveCount(2);

      await chips.getByRole('button', { name: /^Quitar / }).first().click();
      await expect(chips.getByRole('button', { name: /^Quitar / })).toHaveCount(1);

      const url = decoded(page);
      const hasStatus = url.includes('filter[status]=activo');
      const hasName = /filter\[Name__like\]=/.test(url);
      expect(Number(hasStatus) + Number(hasName)).toBe(1);
    } finally {
      await context.close();
    }
  });

  test('the funnel badge counts the active criteria', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page, '?filter[status]=activo');
      await expect(panel(page).getByTestId('filter-panel-badge')).toHaveText('1');
    } finally {
      await context.close();
    }
  });
});
