import { test, expect } from '@playwright/test';
import { USERS, bff, loginAs, tenantUrl, unique } from './support';

/**
 * Arconte "Mesa de entrada" (T9): the screens against the real API through the BFF. The e2e API
 * runs without the n8n reading (and, depending on the run, without object storage), so a file is
 * either accepted (a row Procesando / Revisión / Error appears) or refused with the API's Spanish
 * reason; both are asserted, never the reading itself.
 */
test.describe('Arconte, Mesa de entrada', () => {
  test('the app opens on Estadísticas, Mesa de entrada and the Sellium console', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAdmin);
    try {
      await page.goto(tenantUrl('acme', '/arconte/mesa-de-entrada'));
      await expect(page.getByRole('heading', { level: 1, name: 'Mesa de entrada' })).toBeVisible();
      // Filters and counts render from the API (an empty tenant shows zeros, not an error).
      await expect(page.getByRole('navigation', { name: 'Estados' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Todos\s*\d+$/ })).toBeVisible();
      await expect(page.getByRole('button', { name: '+ Subir documentos' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Exportar aprobados \(\d+\)$/ })).toBeVisible();

      const nav = await bff(page, 'acme', 'GET', '/api/navigation');
      expect(nav.status()).toBe(200);
      const text = JSON.stringify(await nav.json());
      for (const tab of ['estadisticas', 'mesa-de-entrada', 'consola']) expect(text).toContain(tab);
      expect(text).toContain('ArconteConsolePage');
      expect(text).not.toContain('"process"');
    } finally {
      await context.close();
    }
  });

  test('an uploaded file gets its own verdict in the panel, and an accepted one shows in the table', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAdmin);
    try {
      await page.goto(tenantUrl('acme', '/arconte/mesa-de-entrada'));
      // Choosing a file before hydration is lost (the input has no React handler yet): wait until
      // the page has settled (the first list request answered) before picking the file.
      await page.waitForLoadState('networkidle');
      const name = `${unique('factura').replace(/\s+/g, '-')}.pdf`;
      await page.getByLabel('Elegir documentos').setInputFiles({
        name,
        mimeType: 'application/pdf',
        buffer: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`),
      });

      const panel = page.getByTestId('arconte-upload-panel');
      await expect(panel).toBeVisible();
      const item = panel.getByRole('listitem').filter({ hasText: name });
      await expect(item).toBeVisible();
      // The verdict of the API for this file: accepted, or refused with a Spanish reason.
      await expect(item).toContainText(/Aceptado · Leyendo con IA…|Listo · pasó a|No se pudo leer:|Rechazado: .{6,}/);

      if ((await item.getAttribute('data-state')) === 'rejected') {
        // Refused: nothing was created, and the table does not show the file.
        await expect(page.getByTestId('arconte-empty').or(page.getByRole('table'))).toBeVisible();
        await expect(page.getByRole('table').getByText(name)).toHaveCount(0);
      } else {
        // Accepted: the document is in the list, whatever the reading did with it.
        const row = page.getByRole('row').filter({ hasText: name });
        await expect(row).toBeVisible();
        await expect(row).toContainText(/ARC-\d{6}/);
        await expect(row).toContainText(/Procesando|Revisión|Validado|Error/);
        await row.getByRole('link', { name: /^Abrir ARC-/ }).click();
        await expect(page).toHaveURL(/\/arconte\/documentos\/[0-9a-f-]{36}$/);
        await expect(page.getByRole('heading', { level: 1, name: /^ARC-\d{6}$/ })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Eliminar' })).toBeVisible();
      }
    } finally {
      await context.close();
    }
  });

  test('a document that does not exist says so, and the file route answers 404 with the API code', async ({
    browser,
  }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAdmin);
    try {
      const id = '0198a000-0000-7000-8000-000000000000';
      await page.goto(tenantUrl('acme', `/arconte/documentos/${id}`));
      await expect(page.getByRole('heading', { name: 'El documento no existe.' })).toBeVisible();
      const file = await bff(page, 'acme', 'GET', `/api/arconte/documents/${id}/file`);
      expect(file.status(), await file.text()).toBe(404);
      expect(((await file.json()) as { code: string }).code).toBe('ARCONTE_DOCUMENT_NOT_FOUND');
    } finally {
      await context.close();
    }
  });

  test('exporting with nothing approved is refused with the API reason', async ({ browser }) => {
    const { context, page } = await loginAs(browser, USERS.acmeAdmin);
    try {
      const res = await bff(page, 'acme', 'POST', '/api/arconte/documents/export', { format: 'csv' });
      // 409 when nothing is approved; a file only when an earlier run left approved documents.
      expect([200, 409]).toContain(res.status());
      if (res.status() === 409) {
        const body = (await res.json()) as { code: string; message: string };
        expect(body.code).toBe('ARCONTE_NOTHING_TO_EXPORT');
        expect(body.message).toBe('No hay documentos aprobados para exportar.');
      }
    } finally {
      await context.close();
    }
  });
});
