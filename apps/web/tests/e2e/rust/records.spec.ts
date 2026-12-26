import { test, expect } from '@playwright/test';
import { USERS, bff, createRecord, loginAs, tenantUrl, unique } from './support';

/** Records of the builtin Customer object: create/edit in the UI, offset paging end to end. */
test.describe('records: Customer', () => {
  test('creates a customer from the form and edits it from the detail page', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const name = unique('E2E Cliente');
      await page.goto(tenantUrl('bravik', '/sellium/customers'));
      await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible();

      await page.getByTestId('create-entity-button').first().click();
      // Who may also bring them in from a file chooses first (sellium-excel S7).
      await page.getByRole('menuitem', { name: /Un cliente/ }).click();
      const nameInput = page.locator('#field-Name');
      await expect(nameInput).toBeVisible();
      await nameInput.fill(name);
      await page.getByTestId('entity-form-submit').click();
      await expect(page.getByText(name).first()).toBeVisible();

      // Open it, edit the name, save.
      await page.getByText(name).first().click();
      await expect(page.locator('[data-testid="entity-detail-header"]:visible')).toBeVisible();
      await expect(page.getByRole('heading', { name })).toBeVisible();
      const detailUrl = page.url();
      const id = detailUrl.split('/').pop() as string;

      const renamed = `${name} editado`;
      await page.getByTestId('entity-detail-edit').first().click();
      const editInput = page.locator('#field-Name');
      await expect(editInput).toBeVisible();
      await editInput.fill(renamed);
      await page.getByTestId('entity-form-submit').click();
      await expect(page.getByRole('heading', { name: renamed })).toBeVisible();

      // The Rust record carries the edit (not just the screen).
      const res = await bff(page, 'bravik', 'GET', `/api/objects/Customer/records/${id}`);
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { data: { Name: string } };
      expect(body.data.Name).toBe(renamed);
    } finally {
      await context.close();
    }
  });

  test('lists with offset paging: ?pageSize=2 gives pages that do not overlap', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.bravikAdmin);
    try {
      const prefix = unique('E2E Paginado');
      const created: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        created.push((await createRecord(page, 'bravik', 'Customer', { Name: `${prefix} ${i}` })).id);
      }

      // The API envelope: items + total + page + pageSize (legacy offset).
      type Env = { items: Array<{ id: string }>; total: number; page: number; pageSize: number };
      const list = async (n: number): Promise<Env> => {
        const res = await bff(
          page,
          'bravik',
          'GET',
          `/api/objects/Customer/records?legacy=offset&page=${n}&pageSize=2&sort=-createdAt`,
        );
        expect(res.status()).toBe(200);
        return (await res.json()) as Env;
      };
      const first = await list(1);
      const second = await list(2);
      expect(first.items).toHaveLength(2);
      expect(second.items).toHaveLength(2);
      expect(first.page).toBe(1);
      expect(second.page).toBe(2);
      expect(first.pageSize).toBe(2);
      expect(first.total).toBeGreaterThanOrEqual(5);
      const firstIds = first.items.map((r) => r.id);
      expect(second.items.map((r) => r.id).some((id) => firstIds.includes(id))).toBe(false);
      // Newest first: the two last created customers are page 1.
      expect(firstIds).toEqual([created[4], created[3]]);

      // The screen: the pager shows the offset mode and Next goes to page 2.
      await page.goto(tenantUrl('bravik', '/sellium/customers?pageSize=2'));
      // Visited tabs stay mounted (hidden), so scope to the active Clientes panel.
      const panel = page.getByRole('tabpanel', { name: 'Clientes' });
      const pager = panel.getByTestId('pagination');
      await expect(pager).toHaveAttribute('data-mode', 'legacy');
      await expect(panel.getByTestId('pagination-count')).toHaveText(/^Mostrando 1–2 de \d+ registros$/);
      await expect(panel.getByTestId('pagination-prev-disabled')).toBeVisible();
      await panel.getByTestId('pagination-next').click();
      await expect(page).toHaveURL(/page=2/);
      await expect(panel.getByTestId('pagination-prev')).toBeVisible();
      await expect(panel.getByTestId('pagination-page-2')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByText(`${prefix} 2`).first()).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
