import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { USERS, activePanel, createRecord, loginAs, tenantUrl } from './support';

/**
 * List controls of the Clientes list (bravik-tool admin): search, sort, the column picker and the
 * URL as the single source of truth for the view (a reload restores it).
 */

const decoded = (page: Page): string => decodeURIComponent(page.url());

function panel(page: Page) {
  return activePanel(page, 'Clientes');
}

async function openCustomers(page: Page, query = ''): Promise<void> {
  await page.goto(tenantUrl('bravik-tool', `/sellium/customers${query}`));
  await expect(panel(page).getByRole('searchbox', { name: 'Buscar en registros' })).toBeVisible();
}

test.describe('list controls', () => {
  test('search writes ?q= into the URL and narrows the rows', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const needle = randomUUID().slice(0, 8);
      const other = randomUUID().slice(0, 8);
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Buscable ${needle} uno` });
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Buscable ${other} dos` });

      await openCustomers(page);
      await panel(page).getByRole('searchbox', { name: 'Buscar en registros' }).fill(needle);

      await page.waitForURL(new RegExp(`q=${needle}`));
      expect(decoded(page)).toContain(`q=${needle}`);
      await expect(panel(page).getByText(`Buscable ${needle} uno`)).toBeVisible();
      await expect(panel(page).getByText(`Buscable ${other} dos`)).toHaveCount(0);
      await expect(panel(page).getByTestId('entity-list-active-filters')).toContainText(needle);
    } finally {
      await context.close();
    }
  });

  test('clicking a column header sorts through ?sort= (asc, then desc)', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page);
      const header = panel(page).getByRole('columnheader', { name: /Nombre/ });
      await expect(header).toHaveAttribute('aria-sort', 'none');

      await header.getByRole('button').click();
      await page.waitForURL(/sort=Name(&|$)/);
      await expect(header).toHaveAttribute('aria-sort', 'ascending');

      await header.getByRole('button').click();
      await page.waitForURL(/sort=-Name/);
      await expect(header).toHaveAttribute('aria-sort', 'descending');
    } finally {
      await context.close();
    }
  });

  test('the column picker writes ?fields= and hides the unchecked column', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page);
      const phoneHeader = panel(page).getByRole('columnheader', { name: /Teléfono/ });
      await expect(phoneHeader).toBeVisible();

      await panel(page).getByTestId('column-picker-trigger').click();
      const picker = page.getByTestId('column-picker');
      await expect(picker).toBeVisible();
      // Name is always checked and cannot be toggled off.
      await expect(picker.getByTestId('column-toggle-Name')).toBeDisabled();
      await picker.getByTestId('column-toggle-phone').click();

      await page.waitForURL(/fields=/);
      const url = decoded(page);
      expect(url).toContain('fields=Name');
      expect(url).not.toContain('phone');
      await expect(phoneHeader).toHaveCount(0);
      await expect(panel(page).getByRole('columnheader', { name: /Email/ })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('Escape closes the column picker', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      await openCustomers(page);
      await panel(page).getByTestId('column-picker-trigger').click();
      const picker = page.getByTestId('column-picker');
      await expect(picker).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(picker).toBeHidden();
    } finally {
      await context.close();
    }
  });

  test('a reload restores the whole view from the URL', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const needle = randomUUID().slice(0, 8);
      await createRecord(page, 'bravik-tool', 'Customer', { Name: `Restaurable ${needle} vista` });
      await openCustomers(page, `?sort=-Name&q=${needle}&fields=Name,email`);
      const search = panel(page).getByRole('searchbox', { name: 'Buscar en registros' });
      await expect(search).toHaveValue(needle);
      await expect(panel(page).getByRole('columnheader', { name: /Email/ })).toBeVisible();
      await expect(panel(page).getByRole('columnheader', { name: /Teléfono/ })).toHaveCount(0);

      await page.reload();
      await expect(panel(page).getByRole('searchbox', { name: 'Buscar en registros' })).toHaveValue(needle);
      const url = decoded(page);
      expect(url).toContain('sort=-Name');
      expect(url).toContain(`q=${needle}`);
      expect(url).toContain('fields=Name,email');
      await expect(panel(page).getByRole('columnheader', { name: /Email/ })).toBeVisible();
      await expect(panel(page).getByRole('columnheader', { name: /Teléfono/ })).toHaveCount(0);
      await expect(panel(page).getByRole('columnheader', { name: /Nombre/ })).toHaveAttribute(
        'aria-sort',
        'descending',
      );
    } finally {
      await context.close();
    }
  });
});
