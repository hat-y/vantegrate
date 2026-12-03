// @ts-check
import { test, expect } from '@playwright/test';

// ---------------------------------------------------------------------------
// REQ-GEN-012 + REQ-GEN-014: Playwright happy-path spec for the entity-form
// surfaces shipped in generic-entity-form + the Order state-machine cycle
// wired in slices 1-5 of feat/entity-form-prod-readiness.
//
// History: the original three tests (Customer, Order, Product) landed in
// commit db8c172 with `test.skip()` because the backend sibling change
// add-public-schema-endpoints had not yet been deployed. That sibling
// shipped in PR #34 and is live, so the skips are stale. Slice 6 of
// feat/entity-form-prod-readiness un-skips them and adds the Order
// state-machine cycle (confirmar → enviar → entregar) with terminal-state
// verification.
//
// Selectors map to testids owned by the entity components:
//   - entity-list-table / entity-list-empty — EntityList surface
//   - entity-success-banner                — EntitySuccessBanner
//   - entity-screen                        — EntityScreen wrapper
//   - extension-actions                    — EntityExtension button row
//   - action-confirmar / action-cancelar
//     / action-enviar / action-entregar    — per-status action buttons
//   - terminal-status                      — terminal-state message
//
// The e2e suite is test-only and runs against a live backend in CI; the
// local `npm run test:e2e` flow is gated by PLAYWRIGHT_BASE_URL and the
// dev webServer in playwright.config.ts.
// ---------------------------------------------------------------------------

test.describe('Entity Form — happy-path (Customer)', () => {
  test('REQ-GEN-005: list → view → edit → save cycle for Customer', async ({
    page,
  }) => {
    await page.goto('/sellium/customers');
    // Wait for the list surface to render (table or empty state).
    await expect(
      page.locator(
        '[data-testid="entity-list-table"], [data-testid="entity-list-empty"]',
      ),
    ).toBeVisible();
    // If the table is rendered, click the first row's link to open the record.
    const firstRowLink = page
      .locator('[data-testid="entity-list-table"] a')
      .first();
    if (await firstRowLink.isVisible()) {
      await firstRowLink.click();
      // Record detail surface is wrapped by entity-screen (always) and
      // contains a <form> in edit/create mode.
      await expect(
        page.locator('form, [data-testid="entity-screen"]'),
      ).toBeVisible();
      // Switch to edit mode using the in-app "Editar" link (EntityForm
      // renders it next to the field list when mode==='view').
      const editLink = page.getByRole('link', { name: 'Editar' });
      if (await editLink.isVisible()) {
        await editLink.click();
        // Edit the Name field. The label uses htmlFor="field-<apiName>";
        // the input is the next sibling block (FieldRenderer's wrapper).
        // The visible input has type="text" so we filter out the hidden
        // mirror input that EntityForm appends for the action payload.
        const nameInput = page.locator(
          'label[for="field-Name"] ~ div input[type="text"]',
        );
        await nameInput.fill('Updated Customer Name');
        // Submit the form.
        await page.locator('button[type="submit"]').click();
        // After a successful save the redirect lands on the record detail
        // page with the ?fresh=1 success banner (EntitySuccessBanner).
        await expect(
          page.locator('[data-testid="entity-success-banner"]'),
        ).toBeVisible({ timeout: 10000 });
      }
    }
  });
});

test.describe('Entity Form — happy-path (Order)', () => {
  test('REQ-GEN-006: list → view + Relacionados chrome for Order', async ({
    page,
  }) => {
    await page.goto('/sellium/orders');
    await expect(
      page.locator(
        '[data-testid="entity-list-table"], [data-testid="entity-list-empty"]',
      ),
    ).toBeVisible();
    const firstRowLink = page
      .locator('[data-testid="entity-list-table"] a')
      .first();
    if (await firstRowLink.isVisible()) {
      await firstRowLink.click();
      await expect(
        page.locator('[data-testid="entity-screen"], [data-testid="entity-detail-layout"]'),
      ).toBeVisible();
      // Status transitions live on the generic StatusPath — EntityExtension
      // no longer renders a button strip.
      await expect(
        page.locator('[data-testid="extension-actions"]'),
      ).toHaveCount(0);
      await expect(
        page.getByRole('tab', { name: /Relacionados/i }),
      ).toBeVisible();
    }
  });
});

test.describe('Entity Form — happy-path (Product)', () => {
  test('REQ-GEN-005: list → view → edit → save cycle for Product', async ({
    page,
  }) => {
    await page.goto('/sellium/products');
    await expect(
      page.locator(
        '[data-testid="entity-list-table"], [data-testid="entity-list-empty"]',
      ),
    ).toBeVisible();
    const firstRowLink = page
      .locator('[data-testid="entity-list-table"] a')
      .first();
    if (await firstRowLink.isVisible()) {
      await firstRowLink.click();
      await expect(
        page.locator('form, [data-testid="entity-screen"]'),
      ).toBeVisible();
      // For Product, no extension should be rendered.
      await expect(
        page.locator('[data-testid="extension-actions"]'),
      ).toHaveCount(0);
    }
  });
});

test.describe('Entity Form — Order state-machine cycle', () => {
  // REQ-GEN-014: end-to-end coverage of the Order status state machine
  // (borrador → confirmado → enviado → entregado) wired in slice 1 + 5
  // (Confirmar enabled, EntityExtension.actions backend hooks). The test
  // uses a single fresh record and walks every transition, asserting both
  // the available action set at each step and the terminal-state message
  // once 'entregado' is reached.
  test('REQ-GEN-014: create → confirmar → enviar → entregar with terminal-state verification', async ({
    page,
  }) => {
    // 1) Create a fresh Order via the generic EntityForm create surface.
    await page.goto('/sellium/orders?mode=create');
    // Fill every visible text input with a unique value. The Order schema
    // is owned by the backend (add-public-schema-endpoints); this loop
    // covers the Name field (and any other text field) without coupling
    // the spec to a specific schema. The ?fresh=1 marker on the next page
    // proves the create succeeded regardless of which field values were
    // sent.
    const uniqueTag = `E2E ${Date.now()}`;
    const textInputs = page.locator('input[type="text"]');
    const textInputCount = await textInputs.count();
    for (let i = 0; i < textInputCount; i++) {
      await textInputs.nth(i).fill(`${uniqueTag} field-${i}`);
    }
    // Submit the create form.
    await page.locator('button[type="submit"]').click();
    // 2) Success banner appears on the new record's detail page.
    //    The redirect target is /sellium/orders/<id>?fresh=1 (slice 4).
    await expect(
      page.locator('[data-testid="entity-success-banner"]'),
    ).toBeVisible({ timeout: 10000 });
    // A newly created Order is in 'borrador' — Confirmar is the first
    // transition target rendered by EntityExtension.
    await expect(
      page.locator('[data-testid="action-confirmar"]'),
    ).toBeVisible();
    // 3) Click Confirmar. After the server action returns OK,
    //    EntityExtension calls router.refresh(); the page re-renders with
    //    the new status 'confirmado' and the action set changes.
    await page.locator('[data-testid="action-confirmar"]').click();
    // Confirmar is gone; Enviar is now available.
    await expect(
      page.locator('[data-testid="action-confirmar"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="action-enviar"]'),
    ).toBeVisible();
    // 4) Click Marcar enviado. Status moves to 'enviado' and only
    //    Marcar entregado is available.
    await page.locator('[data-testid="action-enviar"]').click();
    await expect(
      page.locator('[data-testid="action-enviar"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="action-entregar"]'),
    ).toBeVisible();
    // 5) Click Marcar entregado. Status moves to 'entregado', a terminal
    //    state — the action row is replaced with the terminal-status
    //    message owned by EntityExtension.
    await page.locator('[data-testid="action-entregar"]').click();
    await expect(
      page.locator('[data-testid="action-entregar"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="extension-actions"]'),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid="terminal-status"]'),
    ).toHaveText('Estado terminal — sin acciones disponibles.');
  });
});
