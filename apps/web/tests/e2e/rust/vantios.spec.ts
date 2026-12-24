import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { USERS, bff, login, tenantUrl, type SeedUser } from './support';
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

/** A real pointer click on «Guardar cambios»: the save bar must never sit under the floating VantiOS button. */
async function clickSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
}

/** The operator set's VantiOS permissions, through its deep link (`?key=…&pane=vantios`). */
async function openVantiosPane(page: Page): Promise<void> {
  await page.goto(tenantUrl('bravik', '/setup/administracion/permission-sets?key=operator&pane=vantios'));
  await expect(page.getByRole('switch', { name: 'Abrir VantiOS' })).toBeVisible();
}

/** Takes orders.confirm away from the operator set again, leaving the seed as it was. */
async function revokeOperatorConfirm(page: Page): Promise<void> {
  await openVantiosPane(page);
  const confirmBox = page.getByRole('switch', { name: 'Confirmar pedido' });
  await expect(confirmBox).toBeChecked();
  await confirmBox.click();
  await expect(confirmBox).not.toBeChecked();
  await clickSave(page);
  await expect(page.getByText('Guardaste los cambios de «Operador de Sellium».')).toBeVisible();
  await expect(confirmBox).not.toBeChecked();
}

test.describe('VantiOS chat', () => {
  test('desktop: FAB, docked panel, streamed answer with a tool step, Esc returns focus', async ({ browser }, info) => {
    test.skip(!STUB_WIRED, 'needs E2E_LLM_STUB_URL and E2E_LLM_STUB_KEY (see run-e2e.sh)');
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      const fab = page.getByRole('button', { name: 'Abrir VantiOS' });
      await expect(fab).toBeVisible();
      // S19b: the button is outside the chat, so it carries the static mark, not an image.
      await expect(fab.locator('svg.vantios-logo')).toBeVisible();
      await expect(fab.locator('.vantios-mark')).toHaveCount(0);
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
      const tabbar = page.getByRole('navigation', { name: 'Navegación móvil' });
      const tab = tabbar.getByRole('button', { name: 'VantiOS' });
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

  test('setup: the VantiOS pages (Resumen, General, Modelo de IA, Consumo y topes, Instrucciones, Conversaciones) render for the administrator, without permissions', async ({ browser }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(page.getByRole('heading', { level: 1, name: 'VantiOS en general' })).toBeVisible();
      // The group has exactly these entries, in this order: Modelo de IA and Conversaciones (S27) come with their admin grants.
      const entries = page
        .getByRole('navigation', { name: 'VantiOS', exact: true })
        .locator('a[href^="/setup/administracion/vantios"]');
      await expect(entries).toHaveText([
        'Resumen',
        'General',
        'Modelo de IA',
        'Consumo y tope',
        'Instrucciones',
        'Conversaciones',
      ]);
      // General: no permissions, no actions table, nothing about grants (S19).
      await expect(page.getByText('Herramientas y permisos')).toHaveCount(0);
      await expect(page.getByText('Acciones que pueden cambiar datos')).toHaveCount(0);
      await expect(page.getByText('Quién la puede usar')).toHaveCount(0);
      await expect(page.getByRole('table')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Privacidad', exact: true })).toBeVisible();
      await expect(page.getByText('Disponible en la próxima fase.')).toBeVisible();
      const name = page.getByLabel('Nombre del asistente');
      await expect(name).toBeVisible();
      await page.waitForLoadState('networkidle');
      const bar = page.getByRole('region', { name: 'Cambios sin guardar' }).or(
        page.getByLabel('Cambios sin guardar'),
      );
      await expect(bar).toHaveCount(0);
      const original = await name.inputValue();
      await name.fill(`${original} e2e`);
      await expect(bar).toBeVisible();
      await shot(page, info, 'setup-1-general-dirty');
      await page.getByRole('button', { name: 'Descartar' }).click();
      await expect(bar).toHaveCount(0);
      await expect(name).toHaveValue(original);

      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios-consumo'));
      await expect(page.getByRole('heading', { level: 1, name: 'Consumo y tope de VantiOS' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Tope de VantiOS' })).toBeVisible();
      // The general cap is read on the company page and changed in a window; closing it untouched asks nothing.
      await page.goto(tenantUrl('bravik', '/setup/aplicaciones/consumo'));
      await expect(page.getByRole('heading', { level: 1, name: 'Consumo y topes' })).toBeVisible();
      await page.getByRole('region', { name: 'Tope general' }).getByRole('button', { name: /^(Cambiar|Poner tope)$/ }).click();
      const cap = page.getByRole('dialog', { name: 'Tope general' });
      await expect(cap.getByRole('radio', { name: /^Sin tope/ })).toBeVisible();
      await cap.getByRole('radio', { name: /^Con tope/ }).check();
      await expect(cap.getByLabel('Tope por mes')).toBeVisible();
      await expect(cap.getByRole('radio', { name: /Pausar VantiOS/ })).toBeVisible();
      // The per-person cap is hidden in the code (L49).
      await expect(cap.getByLabel(/Tope por persona/)).toHaveCount(0);
      await cap.getByRole('button', { name: 'Cancelar' }).click();
      // Choosing «Con tope» on a company without one is a change: it asks before closing.
      const discard = page.getByRole('button', { name: 'Descartar' });
      if (await discard.isVisible()) await discard.click();
      await expect(cap).toHaveCount(0);
      // Models have their own page; the administrator holds `tool.vantios-models:execute`.
      await expect(page.getByRole('combobox', { name: 'Para responder' })).toHaveCount(0);
      const read = await bff(page, 'bravik', 'GET', '/api/setup/vantios/models-settings');
      expect(read.status()).toBe(200);
      expect(Object.keys(await read.json()).sort()).toEqual(['lightModel', 'standardModel']);
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'setup-2-consumo');
      // Both old Modelos addresses land on the general model page; two models only (S26).
      for (const old of ['vantios-consumo#modelos', 'vantios-modelos']) {
        await page.goto(tenantUrl('bravik', `/setup/administracion/${old}`));
        await expect(page).toHaveURL(/\/setup\/administracion\/vantios-modelo$/);
      }
      await expect(page.getByRole('heading', { level: 1, name: 'Modelo de IA general' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Para responder' })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Al llegar al tope' })).toBeVisible();
      await expect(page.getByText('Profundo')).toHaveCount(0);
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'setup-3-modelo');

      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios-instrucciones'));
      await expect(page.getByRole('heading', { level: 1, name: 'Instrucciones' })).toBeVisible();
      // Three tabs, the draft status strip under the header, what VantiOS already brings, and how the text is assembled.
      await expect(page.getByRole('tablist', { name: 'Bloques del perfil' }).getByRole('tab')).toHaveText([
        'Negocio',
        'Reglas',
        'Tono',
      ]);
      await expect(page.getByLabel('Quiénes somos')).toBeVisible();
      await expect(page.getByLabel('Palabras propias')).toBeVisible();
      const strip = page.getByRole('status', { name: 'Estado del borrador' });
      await expect(strip).toBeVisible();
      await expect(strip).toContainText(/Hoy usan la v\d+|Todavía no hay versión publicada/);
      const heading = page.getByRole('heading', { level: 1, name: 'Instrucciones' });
      const headingBox = await heading.boundingBox();
      const stripBox = await strip.boundingBox();
      expect(stripBox && headingBox && stripBox.y >= headingBox.y + headingBox.height).toBe(true);
      await expect(page.getByRole('button', { name: 'Versiones' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Lo que ya trae VantiOS' })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Capas comunes de VantiOS' }).getByText('Bloqueado')).toBeVisible();
      await expect(page.getByRole('region', { name: 'Cómo se arma el prompt' })).toBeVisible();
      await page.getByRole('tab', { name: 'Reglas' }).click();
      await expect(page.getByLabel('Reglas generales')).toBeVisible();
      await expect(page.getByRole('group', { name: 'Alcance de las reglas' }).getByRole('button').first()).toHaveText('Generales');
      await page.getByRole('tab', { name: 'Tono' }).click();
      await expect(page.getByRole('radio', { name: /Cercano/ })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Capas del prompt' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'setup-4-instructions');
    } finally {
      await context.close();
    }
  });

  test('setup: Modelos is a normal grant: a set without it gets no page and 403, and it is assigned and removed in a permission set (S26)', async ({ browser }) => {
    const admin = await loginIn(browser, USERS.bravikAdmin);
    const operator = await loginIn(browser, USERS.bravikOperator);
    const key = 'tool.vantios-models:execute';
    const setKey = 'e2e-setup-no-models';
    let operatorId: string | undefined;
    let assigned = false;
    try {
      const { page } = admin;
      // The administrator set holds the grant like any other grant.
      const sets = (await (await bff(page, 'bravik', 'GET', '/api/setup/permission-sets')).json()) as {
        key: string;
        grants: string[];
      }[];
      expect(sets.find((s) => s.key === 'system_administrator')?.grants).toContain(key);
      // The operator set does not hold it, and the operator has no way in: no Modelos for them.
      expect(sets.find((s) => s.key === 'operator')?.grants).not.toContain(key);
      expect((await bff(operator.page, 'bravik', 'GET', '/api/setup/vantios/models-settings')).status()).toBe(403);

      // A set with setup:manage but without the grant, given to the operator.
      const created = await bff(page, 'bravik', 'POST', '/api/setup/permission-sets', {
        key: setKey,
        label: 'E2E Setup sin Modelos',
        grants: ['setup:manage'],
      });
      expect(created.status(), await created.text()).toBe(201);
      const { users } = (await (await bff(page, 'bravik', 'GET', '/api/setup/users')).json()) as {
        users: { id: string; email: string }[];
      };
      operatorId = users.find((u) => u.email === USERS.bravikOperator.email)?.id;
      expect(operatorId, 'the operator is listed').toBeTruthy();
      const assign = await bff(page, 'bravik', 'POST', `/api/setup/users/${operatorId}/permission-sets/${setKey}`, {});
      expect(assign.status(), await assign.text()).toBe(201);
      assigned = true;

      // Consumo y topes opens for them, without the way to the models, and their API is a 403.
      const op = operator.page;
      await op.goto(tenantUrl('bravik', '/setup/aplicaciones/consumo'));
      await expect(op.getByRole('heading', { level: 1, name: 'Consumo y topes' })).toBeVisible();
      await expect(op.getByRole('region', { name: 'Tope general' })).toBeVisible();
      await expect(op.getByRole('link', { name: 'Ver modelo' })).toHaveCount(0);
      await op.goto(tenantUrl('bravik', '/setup/administracion/vantios-modelo'));
      await expect(op.getByRole('heading', { level: 1, name: 'Modelo de IA general' })).toHaveCount(0);
      expect((await bff(op, 'bravik', 'GET', '/api/setup/vantios/models-settings')).status()).toBe(403);
      expect((await bff(op, 'bravik', 'GET', '/api/setup/vantios/models')).status()).toBe(403);

      // The administrator assigns the grant to that set: the page appears (200 and the form).
      const add = await bff(page, 'bravik', 'PUT', `/api/setup/permission-sets/${setKey}`, {
        grants: ['setup:manage', key],
      });
      expect(add.status(), await add.text()).toBe(200);
      expect((await bff(op, 'bravik', 'GET', '/api/setup/vantios/models-settings')).status()).toBe(200);
      await op.goto(tenantUrl('bravik', '/setup/administracion/vantios-modelo'));
      await expect(op.getByRole('combobox', { name: 'Para responder' })).toBeVisible();

      // And removes it again: back to 403.
      const remove = await bff(page, 'bravik', 'PUT', `/api/setup/permission-sets/${setKey}`, {
        grants: ['setup:manage'],
      });
      expect(remove.status(), await remove.text()).toBe(200);
      expect((await remove.json()).grants).not.toContain(key);
      expect((await bff(op, 'bravik', 'GET', '/api/setup/vantios/models-settings')).status()).toBe(403);

      // The editor lists it in the VantiOS pane as any other VantiOS grant.
      await page.goto(tenantUrl('bravik', `/setup/administracion/permission-sets?key=${setKey}&pane=vantios`));
      await expect(page.getByRole('switch', { name: 'Modelos', exact: true })).not.toBeChecked();
      await expect(page.getByText('Ver y cambiar los modelos de VantiOS')).toBeVisible();
    } finally {
      // Restore the seed whatever happened above: the operator keeps no extra set.
      if (assigned && operatorId) {
        await bff(admin.page, 'bravik', 'DELETE', `/api/setup/users/${operatorId}/permission-sets/${setKey}`).catch(
          () => undefined,
        );
      }
      await bff(admin.page, 'bravik', 'DELETE', `/api/setup/permission-sets/${setKey}`).catch(() => undefined);
      await operator.context.close();
      await admin.context.close();
    }
  });

  test('setup mobile: Consumo y topes, Modelo de IA and General fit a 390 px phone without horizontal scroll', async ({ browser }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin, true);
    try {
      for (const [slug, heading] of [
        ['vantios-consumo', 'Consumo y tope de VantiOS'],
        ['vantios-modelo', 'Modelo de IA general'],
        ['vantios', 'VantiOS en general'],
      ] as const) {
        await page.goto(tenantUrl('bravik', `/setup/administracion/${slug}`));
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        await page.waitForLoadState('networkidle');
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${slug} overflows horizontally`).toBeLessThanOrEqual(0);
        await shot(page, info, `setup-mobile-${slug}`);
      }
      await page.goto(tenantUrl('bravik', '/setup/aplicaciones/consumo'));
      await expect(page.getByRole('heading', { level: 1, name: 'Consumo y topes' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        'the company spend overflows horizontally',
      ).toBeLessThanOrEqual(0);
    } finally {
      await context.close();
    }
  });

  test('setup: an action is granted in a permission set and nowhere else (S13, S19)', async ({ browser }, info) => {
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    // Set once the grant is saved, cleared once it is taken away again: a failure in between still
    // restores the seed in `finally`, so later tests and runs never see the operator holding it.
    let granted = false;
    try {
      // The VantiOS pages carry no table of actions or grants: nothing to assign there.
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios'));
      await expect(page.getByRole('heading', { level: 1, name: 'VantiOS en general' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('table')).toHaveCount(0);
      await expect(page.locator('code').filter({ hasText: /^tool\.vantios/ })).toHaveCount(0);
      // The Setup sidebar (a nav) lists the page; the VantiOS content itself must not link to it.
      await expect(page.locator('a:not(nav a)').filter({ hasText: /Conjuntos de permisos/ })).toHaveCount(0);

      // Open the operator set (holds orders:edit, no VantiOS grant) in Permission Sets.
      await openVantiosPane(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Operador de Sellium', exact: true })).toBeVisible();
      const confirmBox = page.getByRole('switch', { name: 'Confirmar pedido' });
      await expect(confirmBox).not.toBeChecked();
      await expect(page.getByRole('region', { name: 'Cambios sin guardar' })).toHaveCount(0); // nothing to save until a change
      await confirmBox.click();
      await expect(confirmBox).toBeChecked();
      await shot(page, info, 'permission-set-vantios-pane');
      await clickSave(page);
      granted = true;
      await expect(page.getByText('Guardaste los cambios de «Operador de Sellium».')).toBeVisible();
      await expect(page.getByRole('region', { name: 'Cambios sin guardar' })).toHaveCount(0);
      await expect(confirmBox).toBeChecked();

      // Restore the seed: untick and save again.
      await revokeOperatorConfirm(page);
      granted = false;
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
