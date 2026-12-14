import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { USERS, login, tenantUrl, type SeedUser } from './support';
import { ANSWER_DELTAS, STATS_DELTAS, startLlmStub, type LlmStub } from './vantios-llm-stub';

/**
 * VantiOS chat in a real browser against the real stack (T12 follow-up; S1, S3, S4, S5, S6, S7).
 * Only the LLM is simulated (vantios-llm-stub.ts, started here; the API reaches it through
 * E2E_LLM_STUB_URL / E2E_LLM_STUB_KEY, see scripts/e2e/run-e2e.sh):
 *   E2E_LLM_STUB_URL=http://127.0.0.1:3961 E2E_LLM_STUB_KEY=e2e-stub-key-0123456789abcdef \
 *     scripts/e2e/run-e2e.sh vantios
 * Screenshots go to the Playwright output dir and are copied to $TMPDIR/vantios-e2e/.
 */
const SHOTS = path.join(process.env.TMPDIR ?? os.tmpdir(), 'vantios-e2e');
const ANSWER = ANSWER_DELTAS.join('');

/**
 * The streamed-answer test needs the API wired to the stub, which run-e2e.sh only does when both
 * variables are set. A default run (CI, no variables) skips that test and keeps the others.
 */
const STUB_WIRED = Boolean(process.env.E2E_LLM_STUB_URL && process.env.E2E_LLM_STUB_KEY);

let stub: LlmStub | undefined;
test.beforeAll(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  if (STUB_WIRED) stub = await startLlmStub();
});
test.afterAll(async () => {
  await stub?.close();
});

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  fs.copyFileSync(file, path.join(SHOTS, `${name}.png`));
}

async function loginIn(browser: Browser, user: SeedUser, mobile = false) {
  const context = await browser.newContext(
    mobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
      : { viewport: { width: 1440, height: 900 } },
  );
  const page = await context.newPage();
  await login(page, user);
  return { context, page };
}

/** A real pointer click on Guardar: the save bar must never sit under the floating VantiOS button. */
async function clickSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
}

/** The operator set's "VantiOS · Acciones" pane, through its deep link (`?key=…&pane=vantios`). */
async function openVantiosPane(page: Page): Promise<void> {
  await page.goto(tenantUrl('bravik', '/setup/administracion/permission-sets?key=operator&pane=vantios'));
  await expect(page.getByRole('heading', { name: 'VantiOS · Acciones' }).first()).toBeVisible();
}

/** Takes orders.confirm away from the operator set again, leaving the seed as it was. */
async function revokeOperatorConfirm(page: Page): Promise<void> {
  await openVantiosPane(page);
  const confirmBox = page.getByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
  await expect(confirmBox).toBeChecked();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await confirmBox.uncheck();
  await clickSave(page);
  await expect(page.getByText('Acciones de VantiOS guardadas.')).toBeVisible();
  await expect(confirmBox).not.toBeChecked();
}

test.describe('VantiOS chat', () => {
  test('desktop: FAB, docked panel, streamed answer with a tool step, Esc returns focus', async ({ browser }, info) => {
    test.skip(!STUB_WIRED, 'needs E2E_LLM_STUB_URL and E2E_LLM_STUB_KEY (see run-e2e.sh)');
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      const fab = page.getByRole('button', { name: 'Abrir VantiOS' });
      await expect(fab).toBeVisible();
      // S1: the VantiOS SVG mark (spinning arc), not an image.
      await expect(fab.locator('svg.vantios-mark')).toBeVisible();
      await expect(fab.locator('svg.vantios-mark .vantios-mark-arc')).toHaveCount(1);
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'desktop-1-closed');

      // S3: Ctrl+J opens the docked panel.
      await page.keyboard.press('Control+j');
      const panel = page.getByRole('complementary', { name: 'VantiOS' });
      await expect(panel).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-vantios-docked', 'true');
      await expect(panel.getByRole('heading', { name: /^Hola, / })).toBeVisible();
      await expect(panel.locator('.vantios-sug').first()).toBeVisible();
      expect(await panel.locator('.vantios-sug').count()).toBeGreaterThanOrEqual(3);
      const composer = panel.getByLabel('Mensaje para VantiOS');
      await expect(composer).toBeFocused();
      await page.waitForTimeout(800); // let the staggered welcome settle
      await shot(page, info, 'desktop-2-open-welcome');

      // S4/S7: ask, with Enter.
      await composer.fill('¿Qué documentos de Arconte tienen alertas?');
      await composer.press('Enter');
      const assistant = panel.getByTestId('vantios-message-assistant');
      const step = assistant.locator('ul[aria-label="Pasos"] li');
      await expect(step).toHaveCount(1);
      await expect(step).toContainText('Revisando documentos de Arconte');
      await expect(step).toHaveAttribute('data-status', 'ok'); // spinner -> check
      await expect(step.locator('.vantios-ok')).toBeVisible();

      // Streaming: the text grows over several observations before the message finishes.
      const body = assistant.locator('.vantios-md');
      const seen: string[] = [];
      let midShot = false;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const streaming = (await assistant.getAttribute('aria-busy')) === 'true';
        const text = (await body.count()) ? ((await body.innerText()) ?? '').trim() : '';
        if (text && seen[seen.length - 1] !== text) {
          seen.push(text);
          if (streaming && !midShot && seen.length === 2) {
            midShot = true;
            await shot(page, info, 'desktop-3-mid-stream');
          }
        }
        if (!streaming && text) break;
        await page.waitForTimeout(60);
      }
      expect(seen.length, `observations: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < seen.length; i++) expect(seen[i].startsWith(seen[i - 1])).toBe(true);
      expect(midShot).toBe(true);
      await expect(assistant).toHaveAttribute('aria-busy', 'false');
      await expect(body).toContainText(ANSWER.trim());
      await expect(assistant.getByText(/Usó 1 herramienta/)).toBeVisible();
      await shot(page, info, 'desktop-4-finished');
      expect(stub?.calls() ?? 0).toBeGreaterThanOrEqual(2);

      // Esc closes, focus returns to the FAB.
      await page.keyboard.press('Escape');
      await expect(page.locator('#vantios-panel')).toHaveAttribute('data-open', 'false');
      await expect(page.locator('html')).not.toHaveAttribute('data-vantios-docked', 'true');
      await expect(fab).toBeFocused();
    } finally {
      await context.close();
    }
  });

  test('statistics: the step is in Spanish, never the tool id, and the answer follows', async ({ browser }, info) => {
    test.skip(!STUB_WIRED, 'needs E2E_LLM_STUB_URL and E2E_LLM_STUB_KEY (see run-e2e.sh)');
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      await page.keyboard.press('Control+j');
      const panel = page.getByRole('complementary', { name: 'VantiOS' });
      const composer = panel.getByLabel('Mensaje para VantiOS');
      await expect(composer).toBeFocused();
      await composer.fill('Dame las estadísticas de Arconte de los últimos 30 días');
      await composer.press('Enter');
      const assistant = panel.getByTestId('vantios-message-assistant');
      const step = assistant.locator('ul[aria-label="Pasos"] li');
      await expect(step).toHaveCount(1);
      await expect(step).toContainText('Calculando estadísticas de Arconte');
      await expect(step).toHaveAttribute('data-status', 'ok');
      await expect(assistant).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
      await expect(assistant.locator('.vantios-md')).toContainText(STATS_DELTAS.join('').trim());
      await expect(assistant.getByText(/Usó 1 herramienta/)).toBeVisible();
      // The person never reads the technical id of the tool.
      await expect(panel).not.toContainText('arconte.insights');
      await shot(page, info, 'stats-1-answer');
    } finally {
      await context.close();
    }
  });

  test('mobile: bottom tab opens the sheet, composer focused, close returns', async ({ browser }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin, true);
    try {
      const tabbar = page.getByRole('navigation', { name: 'VantiOS' });
      const tab = tabbar.getByRole('button', { name: 'Abrir VantiOS' });
      await expect(tab).toBeVisible();
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'mobile-1-tab');

      await tab.tap();
      const sheet = page.getByRole('dialog', { name: 'VantiOS' });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByLabel('Mensaje para VantiOS')).toBeFocused();
      await page.waitForTimeout(800);
      await shot(page, info, 'mobile-2-sheet-open');

      await sheet.getByRole('button', { name: /^Cerrar VantiOS/ }).tap();
      await expect(sheet).toBeHidden();
      await expect(tab).toBeVisible();
      await expect(tab).toBeFocused();
    } finally {
      await context.close();
    }
  });

  test('setup: settings page and instructions page render', async ({ browser }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(page.getByRole('heading', { level: 1, name: 'VantiOS' })).toBeVisible();
      const name = page.getByLabel('Nombre visible del asistente');
      await expect(name).toBeVisible();
      await page.waitForLoadState('networkidle');
      const bar = page.getByRole('region', { name: 'Cambios sin guardar' }).or(
        page.getByLabel('Cambios sin guardar'),
      );
      await expect(bar).toHaveCount(0);
      const original = await name.inputValue();
      await name.fill(`${original} e2e`);
      await expect(bar).toBeVisible();
      await shot(page, info, 'setup-1-settings-dirty');
      await page.getByRole('button', { name: 'Descartar' }).click();
      await expect(bar).toHaveCount(0);
      await expect(name).toHaveValue(original);

      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios-instrucciones'));
      await expect(page.getByRole('heading', { level: 1, name: 'Instrucciones por cliente' })).toBeVisible();
      const layers = page.getByRole('list', { name: 'Capas del prompt, de arriba hacia abajo' });
      await expect(layers).toBeVisible();
      await expect(layers.getByRole('listitem')).toHaveCount(5);
      await expect(page.getByLabel('Quiénes somos')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'setup-2-instructions');
    } finally {
      await context.close();
    }
  });

  test('setup: the actions table is read-only, and an action is granted in a permission set (S13)', async ({
    browser,
  }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    // Set once the grant is saved, cleared once it is taken away again: a failure in between still
    // restores the seed in `finally`, so later tests and runs never see the operator holding it.
    let granted = false;
    try {
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(page.getByRole('heading', { level: 1, name: 'VantiOS' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      const section = page.locator('#herramientas');
      const table = section.getByRole('table', { name: /^Acciones de escritura/ });
      await expect(table).toBeVisible();
      for (const app of ['Arconte', 'Consola', 'Registros', 'Pedidos de Sellium']) {
        await expect(table.locator('th[scope="rowgroup"]').getByText(app, { exact: true })).toBeVisible();
      }
      await expect(table.locator('tbody code').filter({ hasText: /^tool\.vantios-(arconte|console|records|orders)-/ })).toHaveCount(15);
      // Irreversible ones carry the pill: approve, export, cancel, ship, deliver.
      await expect(table.getByText('Irreversible', { exact: true })).toHaveCount(5);
      await expect(table.getByText('Reversible', { exact: true })).toHaveCount(10);
      // Read-only: no per-action switch or checkbox; the grant is assigned in Permission Sets.
      await expect(section.getByRole('switch', { name: /^Habilitar / })).toHaveCount(0);
      await expect(table.getByRole('switch')).toHaveCount(0);
      await expect(table.getByRole('checkbox')).toHaveCount(0);
      const assign = section.getByRole('link', { name: 'Asignar en Conjuntos de permisos' });
      await expect(assign).toBeVisible();
      await section.scrollIntoViewIfNeeded();
      await shot(page, info, 'setup-3-actions-table');

      // The row of orders.confirm: nobody holds it yet; the seed's operator set must not be listed.
      const confirmRow = table.locator('tbody tr').filter({ hasText: 'tool.vantios-orders-confirm:execute' });
      const shipRow = table.locator('tbody tr').filter({ hasText: 'tool.vantios-orders-ship:execute' });
      const operatorPill = (row: typeof confirmRow) => row.locator('li').filter({ hasText: /^Operador$/ });
      await expect(operatorPill(confirmRow)).toHaveCount(0);

      // Follow the link to Permission Sets and open the operator set (holds orders:edit, no VantiOS grant).
      await assign.click();
      await expect(page).toHaveURL(/\/setup\/administracion\/permission-sets/);
      await expect(page.getByRole('button', { name: 'Operador', exact: true })).toBeVisible();
      await openVantiosPane(page);
      const confirmBox = page.getByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
      await expect(confirmBox).not.toBeChecked();
      await expect(confirmBox).toBeDisabled(); // read-only until Editar
      await page.getByRole('button', { name: 'Editar', exact: true }).click();
      await confirmBox.check();
      await shot(page, info, 'permission-set-vantios-pane');
      await clickSave(page);
      granted = true;
      await expect(page.getByText('Acciones de VantiOS guardadas.')).toBeVisible();
      await page.getByRole('button', { name: 'Editar', exact: true }).waitFor();
      await expect(confirmBox).toBeChecked();

      // Back in Setup > VantiOS. Pinned branch: the operator set holds the screen capability
      // (orders:edit) AND the grant, so it is listed for orders.confirm. It is not listed for
      // orders.ship (it has the screen capability but not that grant).
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(table).toBeVisible();
      await expect(operatorPill(confirmRow)).toHaveCount(1);
      await expect(operatorPill(shipRow)).toHaveCount(0);

      // Restore the seed: untick and save again.
      await revokeOperatorConfirm(page);
      granted = false;
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(operatorPill(confirmRow)).toHaveCount(0);
    } finally {
      if (granted) {
        // Best effort: the original failure is the one to report, not a failed cleanup.
        await revokeOperatorConfirm(page).catch((error: unknown) => {
          console.warn('could not take orders.confirm away from the operator set again:', error);
        });
      }
      await context.close();
    }
  });

  test('a user without tool.vantios:execute does not see the FAB', async ({ browser }) => {
    const { context, page } = await loginIn(browser, USERS.bravikOperator);
    try {
      await expect(page.getByRole('button', { name: /^Cuenta de / })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('button', { name: 'Abrir VantiOS' })).toHaveCount(0);
      await expect(page.locator('#vantios-panel')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
