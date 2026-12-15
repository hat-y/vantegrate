import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { USERS, bff, login, tenantUrl, unique, type SeedUser } from './support';
import { ANSWER_DELTAS, startLlmStub, type LlmStub } from './vantios-llm-stub';

/**
 * Setup › VantiOS › Conversaciones in a real browser against the real stack (T29; S27, S28, S30).
 * A person asks VantiOS (the LLM is the stub of vantios-llm-stub.ts, see run-e2e.sh), marks the
 * answer 👎 with a chip, and an administrator opens that conversation in Conversaciones: the table,
 * the chat next to «lo que pasó por detrás», «Copiar para análisis» and «Ver texto»:
 *   E2E_LLM_STUB_URL=http://127.0.0.1:3961 E2E_LLM_STUB_KEY=e2e-stub-key-0123456789abcdef \
 *     scripts/e2e/run-e2e.sh vantios-conversations
 * Screenshots go to the Playwright output dir and are copied to $TMPDIR/vantios-e2e/.
 */
const SHOTS = path.join(process.env.TMPDIR ?? os.tmpdir(), 'vantios-e2e');
const ANSWER = ANSWER_DELTAS.join('').trim();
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

async function loginIn(browser: Browser, user: SeedUser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  await login(page, user);
  return { context, page };
}

test.describe('VantiOS · Conversaciones', () => {
  test('a user marks an answer 👎 with a chip and the administrator finds it, opens it and exports it', async ({
    browser,
  }, info) => {
    test.skip(!STUB_WIRED, 'needs E2E_LLM_STUB_URL and E2E_LLM_STUB_KEY (see run-e2e.sh)');
    const question = unique('¿Qué documentos de Arconte tienen alertas?');
    const comment = unique('No tenía los números');
    const { context, page } = await loginIn(browser, USERS.bravikAdmin);
    try {
      // 1. The person asks and rates the answer in the real chat (S28).
      await page.keyboard.press('Control+j');
      const panel = page.getByRole('complementary', { name: 'VantiOS' });
      const composer = panel.getByLabel('Mensaje para VantiOS');
      await expect(composer).toBeFocused();
      await composer.fill(question);
      await composer.press('Enter');
      const assistant = panel.getByTestId('vantios-message-assistant');
      await expect(assistant).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
      await expect(assistant.locator('.vantios-md')).toContainText(ANSWER);

      await assistant.getByRole('button', { name: 'Respuesta no útil' }).click();
      const popover = assistant.getByRole('group', { name: '¿Qué estuvo mal?' });
      await expect(popover).toBeVisible();
      for (const chip of ['No entendió la pregunta', 'Datos incorrectos', 'Muy lento', 'Otro']) {
        await expect(popover.getByRole('button', { name: chip })).toBeVisible();
      }
      await popover.getByRole('button', { name: 'Datos incorrectos' }).click();
      await popover.getByLabel('Comentario (opcional)').fill(comment);
      await shot(page, info, 'conv-1-chat-feedback');
      await popover.getByRole('button', { name: 'Enviar' }).click();
      await expect(popover).toBeHidden();
      await expect(assistant.getByRole('button', { name: 'Respuesta no útil' })).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape'); // closes the panel

      // 2. The administrator opens Conversaciones: the table (artboard 05, state 1).
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios-conversaciones'));
      await expect(page.getByRole('heading', { level: 1, name: 'Conversaciones' })).toBeVisible();
      await page.getByLabel('Buscar en el texto').fill(question);
      const table = page.getByRole('table', { name: /Conversaciones de VantiOS/ });
      const row = table.getByRole('row').filter({ hasText: question.slice(0, 40) });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(USERS.bravikAdmin.displayName);
      await expect(row).toContainText('Marcada'); // the 👎 shows in the list
      await expect(row.getByRole('cell').nth(3)).toHaveText('1'); // one turn
      await expect(row.getByRole('cell').nth(4)).toHaveText('1'); // one tool
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'conv-2-table');

      // «Marcadas 👎» keeps it; «Con error» drops it.
      await page.getByRole('group', { name: 'Solo' }).getByRole('button', { name: /Marcadas/ }).click();
      await expect(row).toHaveCount(1);
      await page.getByRole('group', { name: 'Solo' }).getByRole('button', { name: /Marcadas/ }).click();
      await page.getByRole('group', { name: 'Solo' }).getByRole('button', { name: /Con error/ }).click();
      await expect(row).toHaveCount(0);
      await page.getByRole('group', { name: 'Solo' }).getByRole('button', { name: /Con error/ }).click();
      await expect(row).toHaveCount(1);

      // 3. Open it: the chat on the right, what happened behind it on the left (state 2).
      await row.getByRole('button').first().click();
      await expect(page).toHaveURL(/\?c=[0-9a-f-]{36}$/);
      const turnRow = page.getByTestId('conversation-turn');
      await expect(turnRow).toHaveCount(1);
      const behind = turnRow.getByRole('complementary');
      await expect(behind).toContainText('Revisando documentos de Arconte');
      await expect(behind.getByText('arconte.list_docs', { exact: true })).toBeVisible();
      await expect(behind).toContainText('Datos incorrectos');
      await expect(behind).toContainText(`La persona marcó 👎: «${comment}»`);
      await behind.getByText('Ver datos').click();
      await expect(behind.getByLabel('Argumentos de arconte.list_docs')).toBeVisible();
      await expect(behind.getByLabel('Resultado de arconte.list_docs')).toBeVisible();
      const chat = turnRow.getByRole('article');
      await expect(chat).toContainText(question);
      await expect(chat).toContainText(ANSWER);
      await expect(chat.getByRole('img', { name: 'Marcó la respuesta como mala: Datos incorrectos' })).toBeVisible();
      await expect(page.getByText('Apertura registrada')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await shot(page, info, 'conv-3-detail');

      // «Solo con problema»: this turn has one (the 👎), so it stays.
      const only = page.getByRole('button', { name: /Solo con problema/ });
      await only.click();
      await expect(turnRow).toHaveCount(1);
      await only.click();

      // 4. Export (S30): copied to the clipboard in the agreed format...
      await page.getByRole('button', { name: 'Copiar para análisis' }).click();
      await expect(page.getByText('Pegalo en el chat con el agente para analizarlo.')).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const lines = copied.split('\n');
      expect(lines[0]).toBe('CONVERSACIÓN DE VANTIOS PARA ANALIZAR');
      expect(lines[1]).toMatch(/^Conversación: [0-9a-f-]{36}$/);
      expect(lines[2]).toBe('Cliente (tenant): Bravik Tool');
      expect(copied).toContain(`Pregunta: "${question}"`);
      expect(copied).toContain('Herramientas: arconte.list_docs {} → ');
      expect(copied).toContain(`Respuesta: "${ANSWER}"`);
      expect(copied).toContain(`Valoración: 👎 "${comment}" [Datos incorrectos]`);

      // ...and shown as text; Esc closes the dialog first and then goes back to the table.
      await page.getByRole('button', { name: 'Ver texto' }).click();
      const dialog = page.getByRole('dialog', { name: 'Texto para analizar' });
      await expect(dialog.getByLabel('Texto exportado')).toContainText('CONVERSACIÓN DE VANTIOS PARA ANALIZAR');
      await shot(page, info, 'conv-4-text');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\?c=/);
      await page.keyboard.press('Escape');
      await expect(page).not.toHaveURL(/\?c=/);
      await expect(page.getByRole('heading', { level: 1, name: 'Conversaciones' })).toBeVisible();
      await expect(page.getByLabel('Buscar en el texto')).toHaveValue(question);
    } finally {
      await context.close();
    }
  });

  test('the BFF keeps the conversations from someone who is not a setup administrator', async ({ browser }) => {
    const { context, page } = await loginIn(browser, USERS.bravikOperator);
    try {
      const list = await bff(page, 'bravik', 'GET', '/api/setup/vantios/conversations');
      expect(list.status()).toBe(403);
      const one = await bff(
        page,
        'bravik',
        'GET',
        '/api/setup/vantios/conversations/0194f3b4-5c20-7d19-8a3e-2f6b91c0d4e7',
      );
      expect(one.status()).toBe(403);
      const exported = await bff(
        page,
        'bravik',
        'GET',
        '/api/setup/vantios/conversations/0194f3b4-5c20-7d19-8a3e-2f6b91c0d4e7/export',
      );
      expect(exported.status()).toBe(403);
      await page.goto(tenantUrl('bravik', '/setup/administracion/vantios-conversaciones'));
      await expect(page).not.toHaveURL(/vantios-conversaciones/);
    } finally {
      await context.close();
    }
  });
});
