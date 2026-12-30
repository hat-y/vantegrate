// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LabCaseDetailDto, LabCaseDto, LabCaseGroup } from '@vantegrate/api-types';
import { LabTryArcontePage } from '../LabTryArcontePage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/setup/laboratorio/agentes',
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const PATH = '/setup/laboratorio/agentes';
const USED = 'google/gemini-3.1-flash-lite';
const at = (query: string) => window.history.replaceState(null, '', `${PATH}?agente=arconte-reading${query}`);

const row = (over: Partial<LabCaseDto>): LabCaseDto =>
  ({
    id: 'c1',
    fileName: 'a.pdf',
    supplierName: 'Corralón Norte',
    documentType: 'Factura',
    letter: 'A',
    pointOfSale: '0001',
    documentNumber: '00001234',
    issueDate: '2026-06-18',
    currency: 'ARS',
    totalAmount: '143300.00',
    group: 'improve',
    severe: true,
    origin: 'document',
    copies: 2,
    corrected: 3,
    createdAt: '2026-06-20T12:00:00Z',
    ...over,
  }) as LabCaseDto;
const ROWS = [
  row({}),
  row({ id: 'c2', supplierName: 'Ferretería Sur', group: 'reserved' as never, severe: false, origin: 'upload' as never, copies: 1, corrected: 0 }),
  row({ id: 'c3', supplierName: 'Maderas Este', severe: false, copies: 1, corrected: undefined }),
];
const LIST = { cases: ROWS, improveInvoices: 8, reservedInvoices: 12 };

const detail = (over: Partial<LabCaseDetailDto> = {}): LabCaseDetailDto => ({
  summary: row({}),
  contentType: 'application/pdf',
  fields: [
    { field: 'supplierName', value: 'Corralón Norte', read: 'Corralon Nrte' },
    { field: 'totalAmount', value: '143300.00', read: '143300.00' },
    { field: 'currency', value: 'ARS', read: 'ARS' },
    { field: 'cae', value: '70123', read: '70123' },
  ],
  lines: [{ lineNumber: 1, description: 'Cemento', quantity: '20.0000', amount: '1000.00' }],
  readModel: USED,
  readLines: [{ lineNumber: 1, description: 'Cemento', quantity: '20.0000', amount: '1000.00' }],
  revision: 4,
  alsoMoved: 0,
  ...over,
});

type Body = Record<string, unknown> & { fields?: unknown[]; lines?: unknown; reading?: unknown; severe?: boolean };
type Sent = { method: string; url: string; body?: Body };
type Reply = { status?: number; body: unknown };
function open(routes: Record<string, (sent: Sent) => Reply> = {}) {
  const sent: Sent[] = [];
  const all: Record<string, (s: Sent) => Reply> = {
    'GET /api/auth/me': () => ({ body: { user: { permissions: ['tool.agent-lab:execute', 'tool.agent-lab-run:execute', 'tool.agent-lab-settings:execute'] } } }),
    'GET /agents': () => ({ body: [{ key: 'arconte-reading', models: [{ model: USED }] }] }),
    'GET /cases/reviews': () => ({ body: { reviews: [], reading: 0, toReview: 0 } }),
    'GET /models': () => ({ body: { source: 'openrouter', fetchedAt: '2026-12-26T00:00:00Z', models: [] } }),
    'GET /cases': () => ({ body: LIST }),
    'GET /cases/c1': () => ({ body: detail() }),
    ...routes,
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const call = {
      method: init?.method ?? 'GET',
      url: url.replace('/api/setup/lab', ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    sent.push(call);
    const route = all[`${call.method} ${call.url}`] ?? all[`${call.method} ${call.url.split('?')[0]}`];
    if (!route) throw new Error(`no stub for ${call.method} ${call.url}`);
    const reply = route(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LabTryArcontePage />
    </QueryClientProvider>,
  );
  return { sent, posts: () => sent.filter((s) => s.method !== 'GET') };
}

const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name });
const click = async (name: string | RegExp) => fireEvent.click(await button(name));
const input = (label: string) => screen.findByLabelText<HTMLInputElement>(label);
const type = async (label: string, value: string) => fireEvent.change(await input(label), { target: { value } });
const pdf = () => new File(['%PDF-'], 'factura.pdf', { type: 'application/pdf' });
const choose = async () => fireEvent.change(await input('Elegir documento'), { target: { files: [pdf()] } });
const dialog = () => screen.findByRole('dialog');

const datos = () => screen.getByRole('table', { name: 'Datos' });
const rowOf = (label: string) => within(datos()).getByRole('rowheader', { name: label }).closest('tr')!;
/** The cells of a datum after its name. */
const cellsOf = (label: string) => within(rowOf(label)).getAllByRole('cell').map((c) => c.textContent);
const headers = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('columnheader').map((h) => h.textContent);
const qr = (...fields: [string, ...string[]][]) => ({
  body: { status: 'found', fields: fields.map(([field, ...accepts]) => ({ field, accepts })) },
});
const count = () => screen.queryByText(/no coinciden? con el QR fiscal/);

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:doc', revokeObjectURL: () => undefined }));
  at('&vista=casos');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Laboratorio › Casos', () => {
  it('has a tab for them, kept in the address so «Atrás» works', async () => {
    at('');
    open();
    const tab = await screen.findByRole('tab', { name: 'Casos' });
    expect(screen.getByRole('tab', { name: 'Probar' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tab);
    expect(window.location.search).toBe('?agente=arconte-reading&vista=casos');
    expect(await screen.findByText('Corralón Norte')).toBeTruthy();
    window.history.back();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Probar' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('lists each case with its texts, and counts invoices', async () => {
    open();
    const table = await screen.findByRole('table', { name: 'Casos' });
    const text = (name: RegExp) => within(table).getByRole('row', { name }).textContent;
    expect(text(/Corralón Norte/)).toBe(
      'Corralón NorteGraveFactura A 0001-00001234 · 2 copias18/06/2026$ 143.300,00Para ajustarDe Arconte3 datos',
    );
    expect(text(/Ferretería Sur/)).toContain('Para decidirSubidoNada');
    expect(text(/Ferretería Sur/)).not.toContain('copias');
    expect(text(/Maderas Este/)).toContain('Sin lectura');
    expect(screen.getByText('20 facturas · 12 para decidir · 8 para ajustar')).toBeTruthy();
    await type('Buscar un caso', 'ferreteria');
    expect(within(table).queryByRole('row', { name: /Corralón/ })).toBeNull();
    await type('Buscar un caso', '');
    fireEvent.change(screen.getByLabelText('Grupo'), { target: { value: 'reserved' } });
    expect(screen.getAllByRole('row')).toHaveLength(2);
  });

  it('deletes after asking, and recovers from Eliminados', async () => {
    const { posts } = open({
      'GET /cases?deleted=true': () => ({ body: { ...LIST, cases: [row({ deletedAt: '2026-06-21T00:00:00Z' })] } }),
      'POST /cases/delete': () => ({ body: { changed: 2, alsoChanged: 0 } }),
      'POST /cases/restore': () => ({ body: { changed: 1, alsoChanged: 0 } }),
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Elegir Corralón Norte' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Elegir Ferretería Sur' }));
    await click('Eliminar');
    const asked = await dialog();
    expect(within(asked).getByText('¿Eliminar 2 casos?')).toBeTruthy();
    expect(within(asked).getByText('Dejan de usarse en las pruebas nuevas. Los podés recuperar desde Eliminados.')).toBeTruthy();
    expect(posts()).toEqual([]);
    fireEvent.click(within(asked).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('2 casos eliminados.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Ver'), { target: { value: 'deleted' } });
    await click('Recuperar');
    expect(await screen.findByText('Caso recuperado en «Para ajustar».')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(posts().map((p) => [p.url, p.body])).toEqual([
      ['/cases/delete', { ids: ['c1', 'c2'] }],
      ['/cases/restore', { ids: ['c1'] }],
    ]);
  });

  it('says when a recovery brought nothing back, or moved others of the supplier', async () => {
    let answer = { changed: 0, alsoChanged: 0 };
    open({
      'GET /cases?deleted=true': () => ({ body: { ...LIST, cases: [row({ deletedAt: '2026-06-21T00:00:00Z' })] } }),
      'POST /cases/restore': () => ({ body: answer }),
    });
    fireEvent.change(await screen.findByLabelText('Ver'), { target: { value: 'deleted' } });
    await click('Recuperar');
    expect(await screen.findByText('Ese caso ya no está en Eliminados.')).toBeTruthy();
    answer = { changed: 1, alsoChanged: 1 };
    await click('Recuperar');
    expect(
      await screen.findByText('Caso recuperado en «Para ajustar». Otro caso del mismo proveedor pasó a «Para ajustar».'),
    ).toBeTruthy();
  });

  it('warns that changing the group moves the supplier, and says how many others moved', async () => {
    const { posts } = open({ 'POST /cases/group': () => ({ body: { changed: 1, alsoChanged: 2 } }) });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Elegir Corralón Norte' }));
    await click('Cambiar grupo');
    const asked = await dialog();
    expect(within(asked).getByText('Cambian también todos los casos del mismo proveedor.')).toBeTruthy();
    fireEvent.change(within(asked).getByLabelText('Grupo'), { target: { value: 'reserved' } });
    fireEvent.click(within(asked).getByRole('button', { name: 'Cambiar' }));
    expect(
      await screen.findByText('Grupo cambiado. También cambiaron 2 casos más del mismo proveedor.'),
    ).toBeTruthy();
    expect(posts()[0].body).toEqual({ ids: ['c1'], group: 'reserved' });
  });
});

describe('Laboratorio › un caso', () => {
  beforeEach(() => at('&vista=casos&caso=c1'));

  it('shows the file beside the data and what was corrected, and sends only what changes', async () => {
    const { posts } = open({ 'PATCH /cases/c1': () => ({ body: detail({ revision: 5 }) }) });
    expect((await input('CAE')).value).toBe('70123');
    expect(screen.getByTitle('Documento a.pdf').getAttribute('src')).toBe('/api/setup/lab/cases/c1/file');
    expect(screen.getByText('Corregido')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    await type('Total', '148.300,00');
    expect(cellsOf('Total')[0]).toContain('Corregido');
    expect(cellsOf('Total')[1]).toBe('$ 143.300,00');
    await click('Guardar cambios');
    expect(await screen.findByText('Cambios guardados.')).toBeTruthy();
    expect(posts()[0].body).toEqual({ revision: 4, fields: [{ field: 'totalAmount', value: '148300.00' }] });
  });

  it('another writing of what was read is not a correction', async () => {
    open({
      'GET /cases/c1': () => ({
        body: detail({
          fields: [
            { field: 'supplierName', value: 'Corralón Norte', read: 'Corralon Nrte' },
            { field: 'supplierTaxId', value: '30-71234567-1', read: '30712345671' },
            { field: 'letter', value: 'A', read: 'a' },
            { field: 'supplierForeign', value: undefined, read: 'false' },
          ],
        }),
      }),
    });
    expect((await input('CUIT del proveedor')).value).toBe('30-71234567-1');
    expect(screen.getAllByText(/^Corregido$/)).toHaveLength(1);
    expect(cellsOf('Proveedor')).toEqual([expect.stringContaining('Corregido'), 'Corralon Nrte']);
  });

  it('says when a correction changed the group of this case and of others', async () => {
    open({
      'PATCH /cases/c1': () => ({
        body: detail({ revision: 5, alsoMoved: 2, summary: row({ group: 'reserved' as LabCaseGroup }) }),
      }),
    });
    await type('Proveedor', 'Ferretería Sur');
    await click('Guardar cambios');
    expect(
      await screen.findByText(
        'Cambios guardados. Este caso pasó a «Para decidir». Otros 2 casos del mismo proveedor pasaron a «Para ajustar».',
      ),
    ).toBeTruthy();
  });

  it('a CUIT that cannot be is said while it is written, and can be saved', async () => {
    const { posts } = open({ 'PATCH /cases/c1': () => ({ body: detail({ revision: 5 }) }) });
    await type('CUIT del cliente', '30-36151743-1');
    expect(screen.getByText('CUIT inválido: revisá los dígitos en la factura.')).toBeTruthy();
    expect((await input('CUIT del cliente')).getAttribute('aria-describedby')).toMatch(/warning/);
    await type('CUIT del cliente', '30-36151743-8');
    expect(screen.queryByText(/CUIT inválido/)).toBeNull();
    await type('CUIT del cliente', '30-36151743-1');
    await click('Guardar cambios');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ revision: 4, fields: [{ field: 'buyerTaxId', value: '30-36151743-1' }] });
  });

  it('an emptied datum is sent as null', async () => {
    const { posts } = open({ 'PATCH /cases/c1': () => ({ body: detail() }) });
    await type('CAE', '');
    await click('Guardar cambios');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toStrictEqual({ revision: 4, fields: [{ field: 'cae', value: null }] });
  });

  it('a refusal lands on its datum and its line', async () => {
    open({
      'PATCH /cases/c1': () => ({
        status: 422,
        body: {
          errors: [
            { pointer: '/fields/supplierName', detail: 'Falta el nombre del proveedor.' },
            { pointer: '/lines/0/amount', detail: 'El importe no es válido.' },
          ],
        },
      }),
    });
    await type('Proveedor', '');
    await click('Guardar cambios');
    expect(await screen.findByText('Falta el nombre del proveedor.')).toBeTruthy();
    expect((await input('Proveedor')).getAttribute('aria-invalid')).toBe('true');
    expect((await input('Renglón 1: Importe')).getAttribute('aria-invalid')).toBe('true');
  });

  it('a date or an amount that cannot be understood is not sent', async () => {
    const { posts } = open();
    await type('Total', 'mil');
    await click('Guardar cambios');
    expect(await screen.findByText('Escribí un número, por ejemplo 1.234,50.')).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('changed by somebody else: keeps the typing and offers the current one', async () => {
    let current = detail();
    open({
      'GET /cases/c1': () => ({ body: current }),
      'PATCH /cases/c1': () => ({
        status: 409,
        body: { code: 'LAB_CASE_CHANGED', detail: 'Otra persona cambió este caso.' },
      }),
    });
    await type('CAE', '999');
    await click('Guardar cambios');
    expect(await screen.findByText('Otra persona cambió este caso.')).toBeTruthy();
    expect((await input('CAE')).value).toBe('999');
    current = detail({ revision: 5, fields: [{ field: 'cae', value: '555' }] });
    await click('Cargar la versión actual');
    await waitFor(async () => expect((await input('CAE')).value).toBe('555'));
    expect(screen.queryByText('Otra persona cambió este caso.')).toBeNull();
  });

  it('lines can be changed, added and removed', async () => {
    const { posts } = open({ 'PATCH /cases/c1': () => ({ body: detail() }) });
    await type('Renglón 1: Cantidad', '25');
    expect(screen.getByText('Corregidos. Leyó 1 renglón')).toBeTruthy();
    await click('Agregar renglón');
    await type('Renglón 2: Descripción', 'Arena');
    await click('Quitar renglón 1');
    await click('Guardar cambios');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body?.lines).toEqual([
      { lineNumber: 1, code: null, description: 'Arena', quantity: null, unit: null, unitPrice: null, vatRate: null, amount: null },
    ]);
  });

  it('asks before leaving with changes', async () => {
    open();
    await type('CAE', '999');
    fireEvent.click(screen.getByRole('link', { name: 'Lectura de facturas' }));
    expect(within(await dialog()).getByText('¿Salir sin guardar?')).toBeTruthy();
  });

  it('can be deleted, going back to the list', async () => {
    const { posts } = open({ 'POST /cases/delete': () => ({ body: { changed: 1, alsoChanged: 0 } }) });
    await click('Eliminar');
    const asked = await dialog();
    fireEvent.click(within(asked).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Caso eliminado.')).toBeTruthy();
    expect(window.location.search).toBe('?agente=arconte-reading&vista=casos');
    expect(posts()[0].body).toEqual({ ids: ['c1'] });
  });
});

describe('Laboratorio › el caso en tablas (S57, S59-S61, S63)', () => {
  beforeEach(() => at('&vista=casos&caso=c1'));

  const withData = (fields: LabCaseDetailDto['fields'], over: Partial<LabCaseDetailDto> = {}) => () => ({
    body: detail({ fields, ...over }),
  });

  it('has a column for what the model read and one for the QR, only when they are known', async () => {
    open({
      'GET /cases/c1/fiscal-code': () => qr(['totalAmount', '143300.00'], ['currency', 'ARS'], ['letter', 'A', 'M']),
    });
    await screen.findByRole('columnheader', { name: 'Dice el QR' });
    expect(headers('Datos')).toEqual(['Dato', 'Respuesta correcta', 'Leyó el modelo', 'Dice el QR']);
    expect(cellsOf('Proveedor').slice(1)).toEqual(['Corralon Nrte', '']);
    expect(cellsOf('CUIT del cliente').slice(1)).toEqual(['No lo leyó', '']);
    expect(cellsOf('Letra')[2]).toContain('A o M');
    expect(cellsOf('Total')[2]).toBe('$ 143.300,00');
  });

  it('without a reading there is no «Leyó el modelo»', async () => {
    open({ 'GET /cases/c1': () => ({ body: detail({ readModel: undefined }) }) });
    await input('Proveedor');
    expect(headers('Datos')).toEqual(['Dato', 'Respuesta correcta']);
  });

  it('counts an empty currency against the pesos of the QR until it is chosen, before saving', async () => {
    const { posts } = open({
      'GET /cases/c1': withData([{ field: 'supplierName', value: 'Farmacia' }]),
      'GET /cases/c1/fiscal-code': () => qr(['currency', 'ARS']),
    });
    expect((await screen.findByRole('status')).textContent).toBe('1 dato no coincide con el QR fiscal');
    expect(cellsOf('Moneda')[2]).toContain('No coincide');
    fireEvent.change(await input('Moneda'), { target: { value: 'ARS' } });
    expect(count()).toBeNull();
    expect(cellsOf('Moneda')[2]).toBe('ARS');
    fireEvent.change(await input('Moneda'), { target: { value: 'USD' } });
    expect(count()).toBeTruthy();
    expect(posts()).toEqual([]);
  });

  it('other writings of the same datum agree with the QR', async () => {
    open({
      'GET /cases/c1': withData([
        { field: 'pointOfSale', value: '0001' },
        { field: 'documentNumber', value: 'N° 00001234' },
        { field: 'supplierTaxId', value: '30-71234567-1' },
        { field: 'buyerTaxId', value: '30361517438' },
        { field: 'totalAmount', value: '-1500.00' },
        { field: 'letter', value: 'm' },
        { field: 'currency', value: 'ars' },
      ]),
      'GET /cases/c1/fiscal-code': () =>
        qr(
          ['pointOfSale', '1'],
          ['documentNumber', '1234'],
          ['supplierTaxId', '30712345671'],
          ['buyerTaxId', '30-36151743-8'],
          ['totalAmount', '1500.00'],
          ['letter', 'A', 'M'],
          ['currency', 'ARS'],
        ),
    });
    await screen.findByRole('columnheader', { name: 'Dice el QR' });
    expect(count()).toBeNull();
    expect(screen.queryByText('No coincide')).toBeNull();
    await type('Total', '1.600,00');
    await type('Punto de venta', '10');
    expect(count()?.textContent).toBe('2 datos no coinciden con el QR fiscal');
    // What cannot be understood has its own error; it is not reported twice.
    await type('Total', 'mil');
    expect(cellsOf('Total')[cellsOf('Total').length - 1]).not.toContain('No coincide');
  });

  it.each([
    ['failed', () => ({ body: { status: 'failed', fields: [] } })],
    ['none', () => ({ body: { status: 'none', fields: [] } })],
    ['an error', () => ({ status: 500, body: { detail: 'x' } })],
  ])('with %s for a QR the case is corrected and saved as before', async (_, route) => {
    const { sent, posts } = open({
      'GET /cases/c1/fiscal-code': route,
      'PATCH /cases/c1': () => ({ body: detail({ revision: 5 }) }),
    });
    await type('CAE', '999');
    await waitFor(() => expect(sent.some((s) => s.url === '/cases/c1/fiscal-code')).toBe(true));
    expect(headers('Datos')).toEqual(['Dato', 'Respuesta correcta', 'Leyó el modelo']);
    expect(screen.queryByRole('alert')).toBeNull();
    await click('Guardar cambios');
    expect(await screen.findByText('Cambios guardados.')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it('asks for the QR once: saving does not ask again, the file is the same', async () => {
    const { sent } = open({
      'GET /cases/c1/fiscal-code': () => qr(['cae', '70123']),
      'PATCH /cases/c1': () => ({ body: detail({ revision: 5 }) }),
    });
    await screen.findByRole('columnheader', { name: 'Dice el QR' });
    await type('CAE', '999');
    await click('Guardar cambios');
    await screen.findByText('Cambios guardados.');
    // Saving asks for the case again, and only for the case.
    await waitFor(() => expect(sent.filter((s) => s.method === 'GET' && s.url === '/cases/c1')).toHaveLength(2));
    expect(sent.filter((s) => s.url === '/cases/c1/fiscal-code')).toHaveLength(1);
  });

  it('edits the lines in a table, one row each, and takes the person to a wrong one', async () => {
    const { posts } = open();
    await screen.findByRole('table', { name: 'Renglones' });
    expect(headers('Renglones')).toEqual([
      'Descripción', 'Código', 'Unidad', 'Cantidad', 'Precio unitario', 'IVA %', 'Importe', 'Quitar',
    ]);
    await click('Agregar renglón');
    expect(within(screen.getByRole('table', { name: 'Renglones' })).getAllByRole('row')).toHaveLength(3);
    await type('Renglón 2: Importe', 'mil');
    await click('Guardar cambios');
    expect(await screen.findByText('Escribí un número.')).toBeTruthy();
    const wrong = await input('Renglón 2: Importe');
    expect(wrong.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(wrong));
    expect(posts()).toEqual([]);
    await click('Quitar renglón 2');
    await click('Quitar renglón 1');
    expect(screen.queryByRole('table', { name: 'Renglones' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Agregar renglón' })).toBeTruthy();
    expect(screen.queryByText('Sin resultados')).toBeNull();
  });

  it('keeps the focus and the input while several characters are typed', async () => {
    open({ 'GET /cases/c1/fiscal-code': () => qr(['cae', '70123']) });
    await screen.findByRole('columnheader', { name: 'Dice el QR' });
    for (const name of ['CAE', 'Renglón 1: Descripción']) {
      const field = await input(name);
      field.focus();
      for (const value of ['7', '70', '701']) fireEvent.change(field, { target: { value } });
      expect(await input(name)).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe('701');
    }
  });

  it('on a phone both tables are cards where everything is edited', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const { posts } = open({
      'GET /cases/c1/fiscal-code': () => qr(['currency', 'USD']),
      'PATCH /cases/c1': () => ({ body: detail() }),
    });
    const data = await screen.findByRole('list', { name: 'Datos' });
    await within(data).findByText('No coincide');
    expect(within(data).getByText('Leyó el modelo: Corralon Nrte')).toBeTruthy();
    expect(within(data).getByText('Dice el QR: USD')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.change(await input('Moneda'), { target: { value: 'USD' } });
    expect(count()).toBeNull();
    const lines = screen.getByRole('list', { name: 'Renglones' });
    expect(within(lines).getByText('Renglón 1')).toBeTruthy();
    await type('Renglón 1: Descripción', 'Cal');
    expect(within(lines).getByRole('button', { name: 'Quitar renglón 1' })).toBeTruthy();
    await click('Guardar cambios');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ fields: [{ field: 'currency', value: 'USD' }], lines: [{ description: 'Cal' }] });
    width.mockRestore();
  });

  it('a new case has no file kept, so no QR', async () => {
    at('&vista=casos&caso=nuevo');
    const { sent } = open();
    await choose();
    expect(headers('Datos')).toEqual(['Dato', 'Respuesta correcta']);
    expect(sent.some((s) => s.url.endsWith('/fiscal-code'))).toBe(false);
  });
});

describe('Laboratorio › caso nuevo', () => {
  const reading = {
    model: USED,
    inUse: true,
    fields: [{ field: 'supplierName', value: 'Corralón Norte' }],
    lines: [{ lineNumber: 1, description: 'Cemento' }],
  };
  const read = { 'POST /arconte/read': () => ({ body: { results: [reading] } }) };

  it('from Probar takes the file and the reading along, without reading again', async () => {
    at('');
    const { posts } = open({ ...read, 'POST /cases': () => ({ status: 201, body: detail() }) });
    await choose();
    await click('Leer');
    await click('Guardar como caso');
    expect(window.location.search).toBe('?agente=arconte-reading&vista=casos&caso=nuevo');
    expect((await input('Proveedor')).value).toBe('Corralón Norte');
    await type('CUIT del proveedor', '30-1');
    expect(cellsOf('CUIT del proveedor')).toEqual([expect.stringContaining('Corregido'), 'No lo leyó']);
    await click('Guardar caso');
    expect(await screen.findByText('Caso guardado en «Para ajustar».')).toBeTruthy();
    expect(posts().map((p) => p.url)).toEqual(['/arconte/read', '/cases']);
    const sent = posts()[1].body!;
    expect(sent).toMatchObject({
      base64: btoa('%PDF-'),
      fileName: 'factura.pdf',
      severe: false,
      lines: reading.lines,
      reading: { model: USED, fields: reading.fields, lines: reading.lines },
    });
    expect(sent.fields).toContainEqual({ field: 'supplierName', value: 'Corralón Norte' });
    expect(sent.fields).toContainEqual({ field: 'supplierTaxId', value: '30-1' });
    expect(sent.fields).toContainEqual({ field: 'cae', value: null });
    expect(sent.fields).toHaveLength(20);
  });

  it('reads only when asked, and by hand it sends no reading', async () => {
    at('&vista=casos&caso=nuevo');
    const { posts } = open({ 'POST /cases': () => ({ status: 201, body: detail() }) });
    await choose();
    expect(posts()).toEqual([]);
    await type('Proveedor', 'Norte');
    fireEvent.click(screen.getByRole('switch', { name: 'Grave' }));
    await click('Guardar caso');
    expect(await screen.findByText('Caso guardado en «Para ajustar».')).toBeTruthy();
    expect(posts()[0].body?.severe).toBe(true);
    expect(posts()[0].body?.reading).toBeUndefined();
  });

  it('a failed reading keeps the file to fill by hand', async () => {
    at('&vista=casos&caso=nuevo');
    const { posts } = open({
      'POST /arconte/read': () => ({ body: { results: [{ ...reading, fields: [], error: 'El modelo tardó demasiado.' }] } }),
    });
    await choose();
    await click('Leer con el modelo de hoy');
    expect(await screen.findByText('El modelo tardó demasiado.')).toBeTruthy();
    expect(posts()[0].body).toEqual({ base64: btoa('%PDF-'), model: USED, compare: false });
    expect(screen.getByTitle('Documento factura.pdf')).toBeTruthy();
  });

  it('says that the file is already a case', async () => {
    at('&vista=casos&caso=nuevo');
    open({
      'POST /cases': () => ({ status: 409, body: { code: 'LAB_CASE_DUPLICATE', detail: 'Ese archivo ya es un caso.' } }),
    });
    await choose();
    await click('Guardar caso');
    expect(await screen.findByText('Ese archivo ya es un caso.')).toBeTruthy();
    expect(screen.getByTitle('Documento factura.pdf')).toBeTruthy();
  });
});

describe('Laboratorio › desde Arconte', () => {
  it('takes up to 20 approved documents and says which were skipped and why', async () => {
    const documents = Array.from({ length: 21 }, (_, i) => ({ id: `d${i}`, fileName: `f${i}.pdf`, supplierName: `Proveedor ${i}` }));
    const { posts } = open({
      'GET /cases/documents': () => ({ body: { documents } }),
      'POST /cases/from-documents': () => ({
        body: { created: 19, alsoMoved: 0, skipped: [{ documentId: 'd0', reason: 'Ese archivo ya es un caso.' }] },
      }),
    });
    await click('Desde Arconte');
    const window_ = await dialog();
    const boxes = await within(window_).findAllByRole<HTMLInputElement>('checkbox');
    boxes.slice(0, 20).forEach((box) => fireEvent.click(box));
    expect(boxes[20].disabled).toBe(true);
    fireEvent.click(within(window_).getByRole('button', { name: 'Guardar como casos' }));
    expect(await within(window_).findByText('Se guardaron 19 casos.')).toBeTruthy();
    expect(within(window_).getByText('Proveedor 0: Ese archivo ya es un caso.')).toBeTruthy();
    expect(posts()[0].body).toEqual({ documentIds: documents.slice(0, 20).map((d) => d.id), severe: false });
  });
});
