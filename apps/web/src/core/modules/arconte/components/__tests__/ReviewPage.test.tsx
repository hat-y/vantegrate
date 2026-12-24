// @vitest-environment jsdom
// Revisión de documento, seen from the outside: the approve gate, the fixes the panel points at,
// the date mask, the lines tab, the preview and the actions, with the requests that leave the browser.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import ReviewPage from '../ReviewPage';
import type { ArconteDocument } from '../../lib/contract';
import { SETTINGS, installFetch, json, makeDoc, problem, renderWithProviders } from './kit';

import { push, resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const DOC_PATH = '/api/arconte/documents/doc-1';

const OK = (code: string, message = 'Correcto.') => ({ code, severity: 'OK', message }) as never;

/** Total 1.500 but net + IVA = 1.210: TOTALS is an ERROR, the CAE was read with low confidence. */
function brokenDoc(over: Partial<ArconteDocument> = {}): ArconteDocument {
  return makeDoc({
    totalAmount: '1500.00',
    validation: [
      OK('REQUIRED', 'Están todos los datos obligatorios.'),
      {
        code: 'TOTALS',
        severity: 'ERROR',
        message: 'Subtotal + impuestos = total: calculado $ 1.210,00, leído $ 1.500,00, diferencia $ 290,00.',
        field: 'totalAmount',
      } as never,
      { code: 'CONFIDENCE', severity: 'WARN', message: 'Por debajo del umbral de 85%: CAE (62%).' } as never,
    ],
    alerts: [{ code: 'PRICE', level: 'warn', label: 'Subió el precio unitario', message: 'Aceite: subió 12%.' } as never],
    alertCount: 1,
    lines: [
      { lineNumber: 1, code: 'AG-900', description: 'Aceite de girasol', quantity: '40.0000', unit: 'caja', unitPrice: '25.0000', vatRate: '21.00', amount: '1000.00' },
    ],
    ...over,
  });
}

function fixedDoc(over: Partial<ArconteDocument> = {}): ArconteDocument {
  return brokenDoc({
    totalAmount: '1210.00',
    validation: [OK('REQUIRED'), OK('TOTALS', 'Subtotal + impuestos = total: $ 1.000,00 + $ 210,00 = $ 1.210,00.')],
    ...over,
  });
}

interface Server {
  doc: ArconteDocument;
}

function api(server: Server, extra: Parameters<typeof installFetch>[0][] = []) {
  return installFetch(
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    ...extra,
    (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(server.doc) : undefined),
  );
}

const approveButton = () => screen.getByRole('button', { name: 'Aprobar' }) as HTMLButtonElement;
const saveButton = () => screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
const input = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement;
const field = (key: string) => document.getElementById(`f-${key}`) as HTMLInputElement;

async function open(server: Server, extra: Parameters<typeof installFetch>[0][] = []) {
  const f = api(server, extra);
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: server.doc.code });
  return f;
}

beforeEach(() => {
  resetNav();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('approving', () => {
  it('stays blocked while the document has an ERROR, then opens after "Usar calculado" and a save', async () => {
    const server: Server = { doc: brokenDoc() };
    const f = await open(server, [
      (c) =>
        c.url.pathname === DOC_PATH && c.method === 'PATCH'
          ? ((server.doc = fixedDoc()), json(server.doc))
          : undefined,
      (c) =>
        c.url.pathname === `${DOC_PATH}/approve` && c.method === 'POST'
          ? ((server.doc = fixedDoc({ status: 'approved', approvedAt: '2026-06-15T10:00:00Z' })), json(server.doc))
          : undefined,
    ]);

    // Blocked, with the reason, and the panel says what to resolve.
    expect(approveButton().disabled).toBe(true);
    expect(document.getElementById('arconte-approve-why')?.textContent).toBe('Hay 1 error por resolver');
    const panel = screen.getByTestId('to-resolve');
    expect(within(panel).getByText('El total no coincide con la suma de los importes')).toBeTruthy();
    expect(within(panel).getByText('1 error')).toBeTruthy();
    expect(within(panel).getByText('1 advertencia')).toBeTruthy();

    // The field shows the error inline with calculado / leído / diferencia, and the block of amounts the difference.
    const message = document.getElementById('m-totalAmount') as HTMLElement;
    expect(message.textContent).toContain('No coincide con la suma: calculado $ 1.210,00 · leído $ 1.500,00 · diferencia $ 290,00');
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('bad');
    expect(screen.getByTestId('calculated').textContent).toBe('$ 1.210,00');

    // "Ir al campo" lands on the field.
    fireEvent.click(within(panel).getByRole('button', { name: 'Ir al campo: Total' }));
    expect(document.activeElement).toBe(input(/Total leído/));

    // "Usar calculado" fills the total; it is an unsaved change, so approving still waits.
    fireEvent.click(within(message).getByRole('button', { name: 'Usar calculado' }));
    expect(input(/Total leído/).value).toBe('1.210,00');
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('ok');
    expect(approveButton().disabled).toBe(true);
    expect(document.getElementById('arconte-approve-why')?.textContent).toBe('Guardá los cambios para aprobar');
    expect(screen.getByText('Hay cambios sin guardar. Las validaciones se recalculan al guardar.')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);

    // Saving sends only what changed and brings the new validation back.
    fireEvent.click(saveButton());
    await screen.findByText('Cambios guardados y validaciones recalculadas');
    expect(f.last('PATCH', DOC_PATH)?.body).toEqual({ totalAmount: '1210.00' });
    expect(screen.getByText('No quedan validaciones con error: ya podés aprobar.')).toBeTruthy();
    await waitFor(() => expect(approveButton().disabled).toBe(false));
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText('Listo para aprobar')).toBeTruthy();

    fireEvent.click(approveButton());
    await screen.findByText('Ya figura entre los documentos listos para exportar.');
    expect(f.count('POST', `${DOC_PATH}/approve`)).toBe(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Aprobar' })).toBeNull());
    // An approved document is read-only.
    expect(input(/Total leído/).disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it('keeps Aprobar blocked when the save is refused, and tells the API reason', async () => {
    const server: Server = { doc: brokenDoc() };
    await open(server, [
      (c) =>
        c.url.pathname === DOC_PATH && c.method === 'PATCH'
          ? problem(409, 'El documento está aprobado y no se puede modificar.', 'ARCONTE_INVALID_STATE')
          : undefined,
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Usar calculado' }));
    fireEvent.click(saveButton());
    expect(await screen.findByText('El documento está aprobado y no se puede modificar.')).toBeTruthy();
    // The edit is still there to retry.
    expect(input(/Total leído/).value).toBe('1.210,00');
    expect(approveButton().disabled).toBe(true);
  });

  it('is enabled at once for a document without errors, with warnings only', async () => {
    await open({ doc: fixedDoc() });
    expect(approveButton().disabled).toBe(false);
    expect(document.getElementById('arconte-approve-why')?.hidden).toBe(true);
  });
});

describe('the form', () => {
  it('marks only the fields read below the threshold, and the unsaved or corrected ones', async () => {
    await open({ doc: fixedDoc({ correctedFields: ['documentNumber'] }) });
    // CAE (62) is below 85; supplierName (99) and totalAmount (97) are not shown at all.
    expect(screen.getByTestId('confidence-cae').textContent).toBe('Revisar · 62%');
    expect(screen.queryByTestId('confidence-totalAmount')).toBeNull();
    expect(screen.queryByTestId('confidence-supplierName')).toBeNull();
    expect(screen.getAllByText(/Revisar · \d+%/)).toHaveLength(1);
    expect(screen.getByText('corregido')).toBeTruthy();
    expect(screen.getByText(/Se marcan los campos con confianza menor a 85%/)).toBeTruthy();

    // Correcting the field removes the doubt chip.
    fireEvent.change(input(/^CAE/), { target: { value: '74126593048211' } });
    expect(screen.queryByTestId('confidence-cae')).toBeNull();
    expect(screen.getByText('editado')).toBeTruthy();
  });

  it('applies the dd/mm/aaaa mask, rejects an impossible date and sends it as ISO', async () => {
    const server: Server = { doc: fixedDoc() };
    const f = await open(server, [
      (c) => (c.url.pathname === DOC_PATH && c.method === 'PATCH' ? json(fixedDoc({ issueDate: '2026-07-03' })) : undefined),
    ]);
    const date = input(/Fecha de emisión/);
    expect(date.value).toBe('02/06/2026');

    fireEvent.change(date, { target: { value: '31022026' } });
    expect(date.value).toBe('31/02/2026');
    expect(screen.getByText('Fecha inválida. Usá dd/mm/aaaa.')).toBeTruthy();
    expect(date.getAttribute('aria-invalid')).toBe('true');
    expect(saveButton().disabled).toBe(true);

    fireEvent.change(date, { target: { value: '03072026' } });
    expect(date.value).toBe('03/07/2026');
    expect(date.getAttribute('aria-invalid')).toBeNull();
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await screen.findByText('Cambios guardados y validaciones recalculadas');
    expect(f.last('PATCH', DOC_PATH)?.body).toEqual({ issueDate: '2026-07-03' });
  });

  it('is not dirty when an edit is put back to the saved value', async () => {
    await open({ doc: fixedDoc() });
    const name = field('supplierName');
    fireEvent.change(name, { target: { value: 'Otro S.A.' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.change(name, { target: { value: 'Distribuidora Pampa Norte S.R.L.' } });
    expect(saveButton().disabled).toBe(true);
    expect(approveButton().disabled).toBe(false);
  });

  it('shows the difference live while typing the amounts', async () => {
    await open({ doc: fixedDoc() });
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('ok');
    fireEvent.change(input(/Total leído/), { target: { value: '2.000,00' } });
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('bad');
    expect(screen.getByTestId('difference').textContent).toContain('$ 790,00');
    fireEvent.change(input(/Total leído/), { target: { value: '1.210,50' } });
    // Within the tolerance of one peso.
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('ok');
    expect(screen.getByTestId('difference').textContent).toContain('Diferencia dentro de la tolerancia');
  });
});

describe('lines', () => {
  it('edits, adds and removes lines, completes the amount and saves them', async () => {
    const server: Server = { doc: fixedDoc() };
    const f = await open(server, [
      (c) => (c.url.pathname === DOC_PATH && c.method === 'PATCH' ? json(fixedDoc()) : undefined),
    ]);
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    expect(screen.getByRole('tab', { name: /Renglones/ }).getAttribute('aria-selected')).toBe('true');

    const qty = screen.getByLabelText('Cantidad, renglón 1') as HTMLInputElement;
    expect(qty.value).toBe('40,00');
    fireEvent.change(qty, { target: { value: '10' } });
    // Quantity × unit price completes the amount.
    expect((screen.getByLabelText('Importe, renglón 1') as HTMLInputElement).value).toBe('250,00');
    expect(screen.getAllByText('Suma: $ 250,00').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Agregar renglón' }));
    expect(screen.getAllByTestId('arconte-line')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Descripción, renglón 2'), { target: { value: 'Flete' } });
    fireEvent.change(screen.getByLabelText('Precio unitario, renglón 2'), { target: { value: '45.000' } });
    expect((screen.getByLabelText('Importe, renglón 2') as HTMLInputElement).value).toBe('45.000,00');
    expect(screen.getByRole('tab', { name: /Renglones/ }).textContent).toContain('2');

    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await screen.findByText('Cambios guardados y validaciones recalculadas');
    expect(f.last('PATCH', DOC_PATH)?.body).toEqual({
      lines: [
        { code: 'AG-900', description: 'Aceite de girasol', quantity: '10.0000', unit: 'caja', unitPrice: '25.0000', vatRate: '21.00', amount: '250.00' },
        { code: null, description: 'Flete', quantity: '1.0000', unit: 'unidad', unitPrice: '45000.0000', vatRate: '21.00', amount: '45000.00' },
      ],
    });
  });

  it('removes a line', async () => {
    await open({ doc: fixedDoc() });
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar renglón 1' }));
    expect(screen.queryAllByTestId('arconte-line')).toHaveLength(0);
    expect(screen.getByText('Arconte no leyó renglones en este documento.')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
  });

  it('"Ver renglones" in the panel opens the tab', async () => {
    await open({
      doc: fixedDoc({
        validation: [OK('REQUIRED'), { code: 'LINES', severity: 'WARN', message: '1 renglones suman $ 1.000,00 y no coinciden.' } as never],
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ver renglones' }));
    expect(screen.getByRole('tab', { name: /Renglones/ }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('«Para resolver» and the status of the document', () => {
  it('says it cannot be approved yet after a failed reading without failed checks', async () => {
    await open({ doc: fixedDoc({ status: 'error', validation: [] }) });
    const panel = within(screen.getByTestId('to-resolve'));
    expect(panel.queryByText('Listo para aprobar')).toBeNull();
    expect(panel.queryByText('No hay errores ni advertencias.')).toBeNull();
    expect(panel.getByText('Todavía no se puede aprobar')).toBeTruthy();
    expect(panel.getByText('Arconte no pudo leer el documento: releelo para poder aprobarlo.')).toBeTruthy();
    expect(approveButton().disabled).toBe(true);
    expect(document.getElementById('arconte-approve-why')?.textContent).toBe('Releé el documento para poder aprobarlo');
  });

  it.each(['review', 'validated'] as const)('says it is ready to approve in %s without errors', async (status) => {
    await open({ doc: fixedDoc({ status }) });
    expect(within(screen.getByTestId('to-resolve')).getByText('Listo para aprobar')).toBeTruthy();
  });

  it.each(['approved', 'exported'] as const)('does not offer to approve a document that is %s', async (status) => {
    await open({ doc: fixedDoc({ status }) });
    expect(within(screen.getByTestId('to-resolve')).queryByText('Listo para aprobar')).toBeNull();
  });
});

describe('the rest of the page', () => {
  it('offers each action of the header exactly once, with the blocking reason linked to Aprobar', async () => {
    await open({ doc: brokenDoc() });
    for (const name of ['Aprobar', 'Guardar cambios', 'Releer', 'Eliminar']) {
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
    }
    const why = document.getElementById(approveButton().getAttribute('aria-describedby') as string);
    expect(why?.textContent).toBe('Hay 1 error por resolver');
  });

  it('shows the header, the status path and the system information of the document', async () => {
    await open({
      doc: fixedDoc({ processingMs: 4200, model: 'gpt-4.1-mini', source: 'whatsapp', sourceReference: '+54 9 11 5550-0142' }),
    });
    expect(screen.getByText('factura.pdf')).toBeTruthy();
    expect(screen.getByText('89%')).toBeTruthy();
    expect(screen.getByText('4,2 s')).toBeTruthy();
    expect(screen.queryByText('gpt-4.1-mini')).toBeNull();
    expect(screen.getByTestId('status-path-step-review').getAttribute('data-state')).toBe('current');
    expect(screen.getByText('WhatsApp · +54 9 11 5550-0142')).toBeTruthy();
    expect(screen.getByText('12/06/2026', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Documentos' }).getAttribute('href')).toBe('/arconte/mesa-de-entrada');
  });

  it('shows «Correo» as the origin of a mail document without its internal reference', async () => {
    await open({
      doc: fixedDoc({ source: 'email', sourceReference: '0190a1b2:<abc@mail.example>:0' }),
    });
    expect(screen.getByText('Correo')).toBeTruthy();
    expect(screen.queryByText(/abc@mail\.example/)).toBeNull();
  });

  it('shows the sender and subject of a mail document, and neither for another source', async () => {
    await open({
      doc: fixedDoc({ source: 'email', emailFrom: 'ventas@proveedor.example', emailSubject: 'Factura de junio' }),
    });
    expect(screen.getByText('ventas@proveedor.example')).toBeTruthy();
    expect(screen.getByText('Factura de junio')).toBeTruthy();
    expect(screen.getByText(/Asunto:/)).toBeTruthy();
    cleanup();
    await open({ doc: fixedDoc({ source: 'upload' }) });
    expect(screen.queryByText(/Asunto:/)).toBeNull();
    expect(screen.queryByText(/De:/)).toBeNull();
  });

  it('previews a PDF in a frame and an image inline, with zoom', async () => {
    const pdf = await open({ doc: fixedDoc() });
    expect(pdf.calls.length).toBeGreaterThan(0);
    const frame = (await screen.findByTitle('Documento original ARC-000147')) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/api/arconte/documents/doc-1/file');
    expect(screen.getByRole('link', { name: 'Abrir archivo' }).getAttribute('href')).toBe('/api/arconte/documents/doc-1/file');
    fireEvent.click(screen.getByRole('button', { name: 'Acercar vista previa' }));
    expect(screen.getByRole('button', { name: 'Zoom 125 %. Ajustar a la página' })).toBeTruthy();
    expect(frame.style.width).toBe('125%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom 125 %. Ajustar a la página' }));
    expect(screen.getByRole('button', { name: 'Zoom 100 %. Ajustar a la página' })).toBeTruthy();
    cleanup();

    await open({ doc: fixedDoc({ contentType: 'image/png', fileName: 'foto.png' }) });
    const img = (await screen.findByAltText('Vista previa de foto.png')) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/api/arconte/documents/doc-1/file');
  });

  it('reads the document again and polls until it is read, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server: Server = { doc: fixedDoc() };
    const f = await open(server, [
      (c) =>
        c.url.pathname === `${DOC_PATH}/reprocess` && c.method === 'POST'
          ? ((server.doc = fixedDoc({ status: 'processing', validation: [], alerts: [] })), json(server.doc))
          : undefined,
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Releer' }));
    await screen.findByText('Arconte está leyendo el documento… Los datos extraídos aparecen en unos segundos.');
    expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(1);
    // While reading, nothing can be edited, saved, approved or read again.
    expect(approveButton().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Releer' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('to-resolve')).toBeNull();

    const gets = () => f.count('GET', DOC_PATH);
    const before = gets();
    server.doc = fixedDoc({ status: 'validated' });
    await vi.advanceTimersByTimeAsync(3100);
    await waitFor(() => expect(gets()).toBeGreaterThan(before));
    await screen.findByText('Documento leído otra vez');
    await waitFor(() => expect(screen.queryByText(/Arconte está leyendo el documento…/)).toBeNull());
    expect(screen.getByTestId('status-path-step-validated').getAttribute('data-state')).toBe('current');

    const settled = gets();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(gets()).toBe(settled);
  });

  it('asks before deleting, deletes and goes back to the Mesa de entrada', async () => {
    const f = await open({ doc: fixedDoc() }, [
      (c) => (c.url.pathname === DOC_PATH && c.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(screen.getByText('Se eliminará ARC-000147 con sus renglones y el archivo original. Esta acción no se puede deshacer.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(f.count('DELETE', DOC_PATH)).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar documento' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/arconte/mesa-de-entrada'));
    expect(f.count('DELETE', DOC_PATH)).toBe(1);
  });

  it('explains a failed reading and keeps the document editable', async () => {
    await open({ doc: makeDoc({ status: 'error', errorMessage: 'El servicio de lectura no pudo procesar el documento.', validation: [], supplierName: undefined }) });
    expect(screen.getByRole('alert').textContent).toContain('El servicio de lectura no pudo procesar el documento.');
    expect(approveButton().disabled).toBe(true);
    expect(document.getElementById('arconte-approve-why')?.textContent).toBe('Releé el documento para poder aprobarlo');
    expect(field('supplierName').disabled).toBe(false);
  });

  it('says so when the document does not exist', async () => {
    installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === DOC_PATH ? problem(404, 'El documento no existe.', 'ARCONTE_DOCUMENT_NOT_FOUND') : undefined),
    );
    renderWithProviders(<ReviewPage id="doc-1" />);
    expect(await screen.findByText('El documento no existe.', { selector: 'h1' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Volver a la Mesa de entrada' })).toBeTruthy();
  });

  it('lists the alerts apart from the validation and keeps the passed checks collapsed', async () => {
    await open({ doc: fixedDoc() });
    const alerts = screen.getByTestId('alerts-group');
    expect(alerts.textContent).toContain('Avisos · 1');
    expect(alerts.textContent).toContain('Subió el precio unitario');
    expect(alerts.hasAttribute('open')).toBe(false);
    expect(screen.getByTestId('ok-group').textContent).toContain('2 controles correctos');
  });

  it('does not offer a Bejerman sync', async () => {
    await open({ doc: brokenDoc() });
    expect(screen.queryByRole('button', { name: /Bejerman/ })).toBeNull();
  });
});
