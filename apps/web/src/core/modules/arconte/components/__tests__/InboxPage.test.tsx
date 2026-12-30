// @vitest-environment jsdom
// Mesa de entrada, seen from the outside: what the list shows for each filter, the requests that
// leave the browser, the upload panel per file, the export download and the polling.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InboxPage from '../InboxPage';
import GlobalSearch from '@/core/components/ui/GlobalSearch';
import {
  SETTINGS,
  installFetch,
  json,
  listOf,
  makeDoc,
  problem,
  renderWithProviders,
  type Call,
} from './kit';

import { push, resetNav, seedNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const DOCS = [
  makeDoc({ id: 'a', code: 'ARC-000005', status: 'processing', source: 'whatsapp', supplierName: undefined, totalAmount: undefined, confidence: undefined, fileName: 'wa.jpg' }),
  makeDoc({ id: 'b', code: 'ARC-000004', status: 'review', source: 'email', alertCount: 2, alerts: [{ code: 'AMOUNT', level: 'warn', label: 'Importe superior al habitual', message: 'm' } as never, { code: 'PRICE', level: 'warn', label: 'Subió el precio unitario', message: 'm' } as never], confidence: '74' }),
  makeDoc({ id: 'c', code: 'ARC-000003', status: 'validated', source: 'upload' }),
  makeDoc({ id: 'd', code: 'ARC-000002', status: 'approved', source: 'upload', supplierName: 'Papelera Los Andes S.A.' }),
  makeDoc({ id: 'e', code: 'ARC-000001', status: 'exported', source: 'upload' }),
  makeDoc({ id: 'f', code: 'ARC-000000', status: 'error', source: 'email', errorMessage: 'Formato no soportado: .heic.' }),
];

function api(documents = DOCS, settings = SETTINGS) {
  return installFetch(
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(settings) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(documents)) : undefined),
  );
}

/** `POST documents/states`: answers for the ids asked, from what `of` knows about each. */
function states(of: (id: string) => Record<string, unknown> | undefined) {
  return (c: Call) =>
    c.url.pathname === '/api/arconte/documents/states'
      ? json({ documents: (c.body as { ids: string[] }).ids.flatMap((id) => (of(id) ? [{ id, ...of(id) }] : [])) })
      : undefined;
}

const row = (code: string) => screen.getByTestId(`arconte-row-${code}`);
const filterButton = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}\\s*\\d+$`) });

beforeEach(() => {
  resetNav();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('origin of mailed documents', () => {
  it('shows sender and subject on mail rows only', async () => {
    api([
      makeDoc({ id: 'm', code: 'ARC-000010', source: 'email', emailFrom: 'ventas@proveedor.example', emailSubject: 'Factura de junio' }),
      makeDoc({ id: 'u', code: 'ARC-000009', source: 'upload' }),
    ]);
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000010');
    expect(within(row('ARC-000010')).getByText('ventas@proveedor.example')).toBeTruthy();
    expect(within(row('ARC-000010')).getByText('Factura de junio')).toBeTruthy();
    expect(within(row('ARC-000009')).queryByTestId('arconte-email-from')).toBeNull();
    expect(within(row('ARC-000009')).queryByTestId('arconte-email-subject')).toBeNull();
  });
});

describe('the «/» key', () => {
  it('moves to the search of the list after ticking a row', async () => {
    api();
    renderWithProviders(
      <>
        <GlobalSearch />
        <InboxPage />
      </>,
    );
    await screen.findByTestId('arconte-row-ARC-000002');
    const box = within(row('ARC-000002')).getByRole('checkbox');
    fireEvent.click(box);
    box.focus();
    fireEvent.keyDown(box, { key: '/' });
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar en registros' }));
  });
});

describe('filters and counts', () => {
  it('shows every status with its count and narrows the table to the chosen one', async () => {
    api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');

    expect(filterButton('Todos').textContent).toContain('6');
    expect(filterButton('Revisión').textContent).toContain('1');
    expect(filterButton('Procesando').textContent).toContain('1');
    expect(filterButton('Con alertas').textContent).toContain('1');

    fireEvent.click(filterButton('Error'));
    expect(screen.getByTestId('arconte-row-ARC-000000')).toBeTruthy();
    expect(screen.queryByTestId('arconte-row-ARC-000004')).toBeNull();
    expect(within(row('ARC-000000')).getByText('Formato no soportado: .heic.')).toBeTruthy();

    fireEvent.click(filterButton('Con alertas'));
    expect(screen.getByTestId('arconte-row-ARC-000004')).toBeTruthy();
    expect(screen.queryByTestId('arconte-row-ARC-000000')).toBeNull();
    expect(within(row('ARC-000004')).getByRole('img', { name: /2 alertas: Importe superior al habitual, Subió el precio unitario/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Con alertas/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('offers the checkbox only on Aprobado and Exportado rows, and select-all picks those', async () => {
    api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');

    for (const code of ['ARC-000005', 'ARC-000004', 'ARC-000003', 'ARC-000000']) {
      expect(within(row(code)).queryByRole('checkbox')).toBeNull();
    }
    expect(within(row('ARC-000002')).getByRole('checkbox', { name: 'Seleccionar ARC-000002 para exportar' })).toBeTruthy();
    expect(within(row('ARC-000001')).getByRole('checkbox')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar todos los documentos que se pueden exportar' }));
    expect(screen.getByRole('button', { name: /Exportar seleccionados \(2\)/ })).toBeTruthy();
  });

  it('asks the API for the default period of the settings, then for the one picked via FilterPanel', async () => {
    const f = api(DOCS, { ...SETTINGS, defaultDays: 60 });
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');
    expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('days')).toBe('60');
    expect(screen.getByText('Recibidos: Últimos 60 días')).toBeTruthy();

    fireEvent.click(screen.getByTestId('arconte-filter-panel-trigger'));
    fireEvent.click(screen.getByRole('button', { name: /Agregar condición/i }));
    fireEvent.change(screen.getByLabelText('Campo de la condición Recibidos'), { target: { value: 'days' } });
    fireEvent.change(screen.getByLabelText('Valor de Recibidos'), { target: { value: '365' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('days')).toBe('365'));
    expect(screen.getByText('Recibidos: Último año')).toBeTruthy();
  });

  it('filters by origin (inside FilterPanel) and by search on the server, and each can be removed', async () => {
    const f = api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');

    fireEvent.click(screen.getByTestId('arconte-filter-panel-trigger'));
    fireEvent.click(screen.getByRole('button', { name: /Agregar condición/i }));
    fireEvent.change(screen.getByLabelText('Campo de la condición Recibidos'), { target: { value: 'source' } });
    fireEvent.change(screen.getByLabelText('Valor de Origen'), { target: { value: 'whatsapp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('source')).toBe('whatsapp'));
    expect(screen.getByRole('button', { name: 'Quitar filtro de origen WhatsApp' })).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar en registros' }), { target: { value: 'pampa' } });
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('q')).toBe('pampa'));

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar' }));
    await waitFor(() => {
      const url = f.last('GET', '/api/arconte/documents')?.url;
      expect(url?.searchParams.get('source')).toBeNull();
      expect(url?.searchParams.get('q')).toBeNull();
    });
  });

  it('reloads the period, the origin, the search and the status from the address', async () => {
    seedNav('days=365&source=email&q=pampa&status=error');
    const f = api();
    renderWithProviders(<InboxPage />);
    await waitFor(() => {
      const url = f.last('GET', '/api/arconte/documents')?.url;
      expect(url?.searchParams.get('days')).toBe('365');
      expect(url?.searchParams.get('source')).toBe('email');
      expect(url?.searchParams.get('q')).toBe('pampa');
    });
    expect(screen.getByRole('button', { name: /^Error/ }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('searchbox', { name: 'Buscar en registros' }) as HTMLInputElement).value).toBe('pampa');
  });

  it('sorts and paginates on the server, and Tab stays inside Columnas', async () => {
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) =>
        c.url.pathname === '/api/arconte/documents' && c.method === 'GET'
          ? json(listOf(DOCS, { total: 45, page: Number(c.url.searchParams.get('page') ?? '1'), pageSize: Number(c.url.searchParams.get('pageSize') ?? '20') }))
          : undefined,
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');

    fireEvent.click(screen.getByRole('button', { name: 'Total' }));
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('sort')).toBe('totalAmount:asc'));

    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('page')).toBe('2'));

    fireEvent.change(screen.getByTestId('data-table-page-size'), { target: { value: '50' } });
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('pageSize')).toBe('50'));

    fireEvent.click(screen.getByRole('button', { name: 'Columnas' }));
    const last = screen.getByRole('checkbox', { name: 'Confianza' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Número y tipo' }));
  });

  it('explains an empty status and offers the way out', async () => {
    api([DOCS[0]]);
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');
    fireEvent.click(filterButton('Aprobado'));
    expect(screen.getByText('No hay documentos en este estado.')).toBeTruthy();
    expect(screen.getByTestId('arconte-empty').textContent).toContain('Filtros activos: Aprobado');
    fireEvent.click(screen.getByRole('button', { name: 'Ver todos los estados' }));
    expect(screen.getByTestId('arconte-row-ARC-000005')).toBeTruthy();
  });

  it('offers «Todo» in the period, asks the API for every date and says so', async () => {
    const f = api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');

    fireEvent.click(screen.getByTestId('arconte-filter-panel-trigger'));
    fireEvent.click(screen.getByRole('button', { name: /Agregar condición/i }));
    fireEvent.change(screen.getByLabelText('Campo de la condición Recibidos'), { target: { value: 'days' } });
    fireEvent.change(screen.getByLabelText('Valor de Recibidos'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));

    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('days')).toBe('all'));
    expect(screen.getByText('Recibidos: Todo')).toBeTruthy();
  });

  it('says there are no documents at all only when every date is empty', async () => {
    seedNav('days=0');
    api([]);
    renderWithProviders(<InboxPage />);
    expect(await screen.findByText('Todavía no hay documentos.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ver todo' })).toBeNull();
  });

  it('offers everything when the last year is empty', async () => {
    const f = api([], { ...SETTINGS, defaultDays: 365 });
    renderWithProviders(<InboxPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver todo' }));
    await waitFor(() => expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('days')).toBe('all'));
  });

  it('keeps the pending work global under a chip, in plural, and names no period for every date', async () => {
    seedNav('days=0&status=review');
    installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) =>
        c.url.pathname === '/api/arconte/documents'
          ? json(listOf([], { summary: { toReview: 6, readyToExport: 3, straightThroughPct: 40 } }))
          : undefined,
    );
    renderWithProviders(<InboxPage />);
    expect((await screen.findByText(/En toda la mesa/)).textContent).toBe(
      'En toda la mesa: 6 por revisar o aprobar · 3 listos para exportar',
    );
    expect(screen.getByText(/sin que nadie/).textContent).toBe('40% pasan sin que nadie los toque');
  });

  it('shows the summary line of the API and hides a column chosen in Columnas', async () => {
    api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');
    expect(screen.getByText(/En toda la mesa/).textContent).toBe(
      'En toda la mesa: 2 por revisar o aprobar · 1 listo para exportar',
    );
    expect(screen.getByText(/sin que nadie/).textContent).toBe('En el período, 50% pasan sin que nadie los toque');

    expect(screen.getByRole('columnheader', { name: 'Confianza' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Columnas' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confianza' }));
    expect(screen.queryByRole('columnheader', { name: 'Confianza' })).toBeNull();
  });

  it('opens the record when a row is clicked', async () => {
    api();
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');
    fireEvent.click(within(row('ARC-000003')).getByText('Distribuidora Pampa Norte S.R.L.'));
    expect(push).toHaveBeenCalledWith('/arconte/documentos/c');
  });
});

describe('export', () => {
  it('downloads the chosen documents in the chosen format and refreshes the list', async () => {
    const created: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: (b: Blob) => {
        created.push(b);
        return 'blob:x';
      },
      revokeObjectURL: () => undefined,
    }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloaded.push(this.download);
    });
    const downloaded: string[] = [];
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(DOCS)) : undefined),
      (c) =>
        c.url.pathname === '/api/arconte/documents/export'
          ? new Response('a;b', {
              status: 200,
              headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': 'attachment; filename="arconte-export-20260615.csv"',
              },
            })
          : undefined,
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000002');

    // Nothing ticked: the button exports every approved document (1).
    expect(screen.getByRole('button', { name: /Exportar aprobados \(1\)/ })).toBeTruthy();
    fireEvent.click(within(row('ARC-000002')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Exportar seleccionados \(1\)/ }));
    expect(screen.getByText('Se exportan los 1 documentos tildados.')).toBeTruthy();
    const lists = f.count('GET', '/api/arconte/documents');
    fireEvent.click(screen.getByRole('menuitem', { name: /CSV para Excel en español, con punto y coma/ }));

    await screen.findByText('Archivo generado');
    expect(f.last('POST', '/api/arconte/documents/export')?.body).toEqual({ format: 'csv-semicolon', ids: ['d'] });
    expect(created).toHaveLength(1);
    expect(await created[0].text()).toBe('a;b');
    expect(downloaded).toEqual(['arconte-export-20260615.csv']);
    await waitFor(() => expect(f.count('GET', '/api/arconte/documents')).toBeGreaterThan(lists));
    // The selection is cleared once exported.
    expect(screen.getByRole('button', { name: /Exportar aprobados/ })).toBeTruthy();
    click.mockRestore();
  });

  it('exports every approved document when none is ticked, with the format the API names', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(DOCS)) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents/export' ? new Response('x', { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }) : undefined),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000002');
    fireEvent.click(screen.getByRole('button', { name: /Exportar aprobados \(1\)/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Excel/ }));
    await screen.findByText('Archivo generado');
    expect(f.last('POST', '/api/arconte/documents/export')?.body).toEqual({ format: 'xlsx' });
  });

  it('says how many documents went in the file, as the API counted them', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(DOCS)) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents/export' ? new Response('x', { status: 200, headers: { 'X-Arconte-Exported-Count': '5000' } }) : undefined),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000002');
    fireEvent.click(screen.getByRole('button', { name: /Exportar aprobados \(1\)/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Excel/ }));
    expect(await screen.findByText('Los 5000 documentos del archivo (.xlsx) ahora figuran como exportados.')).toBeTruthy();
  });

  it('reports the API reason when there is nothing to export', async () => {
    installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(DOCS)) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents/export' ? problem(409, 'No hay documentos aprobados para exportar.', 'ARCONTE_NOTHING_TO_EXPORT') : undefined),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000002');
    fireEvent.click(screen.getByRole('button', { name: /Exportar aprobados/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Texto separado por tabulaciones/ }));
    expect(await screen.findByText('No se pudo exportar')).toBeTruthy();
    expect(screen.getByText('No hay documentos aprobados para exportar.')).toBeTruthy();
  });
});

describe('polling', () => {
  it('refreshes every few seconds while a document is Procesando and stops once none is', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let round = 0;
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => {
        if (c.url.pathname !== '/api/arconte/documents') return undefined;
        round += 1;
        const docs = round < 3 ? [DOCS[0]] : [makeDoc({ id: 'a', code: 'ARC-000005', status: 'review' })];
        return json(listOf(docs));
      },
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000005');
    expect(f.count('GET', '/api/arconte/documents')).toBe(1);

    await vi.advanceTimersByTimeAsync(4100);
    await waitFor(() => expect(f.count('GET', '/api/arconte/documents')).toBe(2));
    await vi.advanceTimersByTimeAsync(4100);
    await waitFor(() => expect(f.count('GET', '/api/arconte/documents')).toBe(3));
    await waitFor(() => expect(within(row('ARC-000005')).getByText('Revisión')).toBeTruthy());

    // No document is Procesando any more: the polling is over.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.count('GET', '/api/arconte/documents')).toBe(3);
  });

  it('does not poll when nothing is being read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = api(DOCS.slice(1));
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000004');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.count('GET', '/api/arconte/documents')).toBe(1);
  });
});

// ── Upload ────────────────────────────────────────────────────────────────────────────────────

class FakeXhr {
  static all: FakeXhr[] = [];
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  responseText = '';
  method = '';
  url = '';
  fileName = '';
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  send(form: FormData) {
    this.fileName = (form.get('files') as File).name;
    FakeXhr.all.push(this);
  }
  progress(percent: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded: percent, total: 100 });
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

function fileOf(name: string, size = 1000, type = 'application/pdf'): File {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

function chooseFiles(files: File[]) {
  const input = screen.getByLabelText('Elegir documentos') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
}

describe('upload', () => {
  beforeEach(() => {
    FakeXhr.all = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });

  it('shows progress per file and the API verdict of each: accepted or rejected with its reason', async () => {
    let docs = [DOCS[2]];
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(docs)) : undefined),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');

    chooseFiles([
      fileOf('factura.pdf', 842 * 1024),
      fileOf('IMG_4502.heic', 3 * 1024 * 1024, 'image/heic'),
      fileOf('enorme.png', 5 * 1024 * 1024 + 300 * 1024, 'image/png'),
    ]);

    const panel = await screen.findByTestId('arconte-upload-panel');
    // One request per file, to the BFF upload route, as multipart; the oversized one never leaves.
    expect(FakeXhr.all.map((x) => [x.method, x.url, x.fileName])).toEqual([
      ['POST', '/api/arconte/documents/upload', 'factura.pdf'],
      ['POST', '/api/arconte/documents/upload', 'IMG_4502.heic'],
    ]);
    expect(within(panel).getByText('Rechazado: El archivo pesa más de 4 MB (5,3 MB). Subilo con menor resolución.')).toBeTruthy();

    FakeXhr.all[0].progress(40);
    await waitFor(() =>
      expect(within(panel).getByRole('progressbar', { name: 'Progreso de factura.pdf' }).getAttribute('aria-valuenow')).toBe('40'),
    );
    expect(within(panel).getByText('Subiendo… 40%')).toBeTruthy();

    // The API accepts the first and rejects the second with its Spanish reason.
    docs = [makeDoc({ id: 'new', code: 'ARC-000006', status: 'processing', fileName: 'factura.pdf' }), DOCS[2]];
    FakeXhr.all[0].answer(200, { files: [{ fileName: 'factura.pdf', accepted: true, documentId: 'new', code: null, reason: null }] });
    FakeXhr.all[1].answer(200, {
      files: [{ fileName: 'IMG_4502.heic', accepted: false, code: 'ARCONTE_FILE_TYPE_NOT_SUPPORTED', reason: 'Formato no soportado: .heic. Arconte lee PDF, PNG, JPG y WEBP.' }],
    });
    expect(await within(panel).findByText('Aceptado · Leyendo con IA…')).toBeTruthy();
    expect(within(panel).getByText('Rechazado: Formato no soportado: .heic. Arconte lee PDF, PNG, JPG y WEBP.')).toBeTruthy();
    const accepted = screen.getByText('Se aceptó 1 archivo y se rechazaron 2');
    expect(accepted.closest('[role="status"], [role="region"], [role="alert"]')?.className).toContain('top-32');
    expect(panel.contains(accepted)).toBe(false);
    expect(within(panel).getByRole('status').textContent).toBe('0 de 3 listos · 2 rechazados');

    // The new document shows up in the table as Procesando (the list was refreshed).
    expect(await screen.findByTestId('arconte-row-ARC-000006')).toBeTruthy();
    expect(f.count('GET', '/api/arconte/documents')).toBeGreaterThan(1);
  });

  it('marks the file as done once Arconte read it, and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status = 'processing';
    installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf([DOCS[2]])) : undefined),
      states(() => ({ status })),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');
    chooseFiles([fileOf('factura.pdf')]);
    const panel = await screen.findByTestId('arconte-upload-panel');
    FakeXhr.all[0].answer(200, { files: [{ fileName: 'factura.pdf', accepted: true, documentId: 'new' }] });
    await within(panel).findByText('Aceptado · Leyendo con IA…');

    status = 'review';
    await vi.advanceTimersByTimeAsync(4100);
    expect(await within(panel).findByText('Listo · pasó a Revisión')).toBeTruthy();
    const finished = screen.getByText('Arconte terminó de leer el documento');
    expect(finished.closest('[role="status"], [role="region"], [role="alert"]')?.className).toContain('top-32');
    expect(panel.contains(finished)).toBe(false);
    expect(within(panel).getByRole('status').textContent).toBe('1 de 1 listos');
  });

  it('says the end of every file with one request for all of them, whatever the list shows, and then stops asking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    seedNav('status=approved&page=3');
    let read = false;
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      // None of the uploaded documents is ever in the page of the list.
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf([DOCS[3]])) : undefined),
      states((id) =>
        !read
          ? { status: 'processing' }
          : id === 'n1'
            ? { status: 'validated' }
            : id === 'n2'
              ? { status: 'error', errorMessage: 'Formato no soportado: .heic.' }
              : undefined,
      ),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000002');
    chooseFiles([fileOf('uno.pdf'), fileOf('dos.pdf'), fileOf('tres.pdf')]);
    FakeXhr.all.forEach((x, i) => x.answer(200, { files: [{ fileName: x.fileName, accepted: true, documentId: `n${i + 1}` }] }));
    const panel = await screen.findByTestId('arconte-upload-panel');
    await waitFor(() => expect(within(panel).getAllByText('Aceptado · Leyendo con IA…')).toHaveLength(3));
    expect(within(panel).getByRole('status').textContent).toBe('0 de 3 listos');

    const before = f.count('POST', '/api/arconte/documents/states');
    const lists = f.count('GET', '/api/arconte/documents');
    read = true;
    await vi.advanceTimersByTimeAsync(4100);
    expect(await within(panel).findByText('Listo · pasó a Validado')).toBeTruthy();
    expect(within(panel).getByText('No se pudo leer: Formato no soportado: .heic.')).toBeTruthy();
    expect(within(panel).getByText('No se pudo leer: El documento ya no está en Arconte.')).toBeTruthy();
    expect(within(panel).getByRole('status').textContent).toBe('1 de 3 listos · 2 con error');
    expect(f.count('POST', '/api/arconte/documents/states')).toBe(before + 1);
    expect((f.last('POST', '/api/arconte/documents/states')?.body as { ids: string[] }).ids.sort()).toEqual(['n1', 'n2', 'n3']);
    // The list is read again, so its counts follow.
    await waitFor(() => expect(f.count('GET', '/api/arconte/documents')).toBeGreaterThan(lists));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.count('POST', '/api/arconte/documents/states')).toBe(before + 1);
  });

  it('waits for a slow queue while files still finish, and gives up on the ones that stop moving', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let first = 'processing';
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf([DOCS[2]])) : undefined),
      states((id) => (id === 'n1' ? { status: first } : { status: 'processing', processingStuck: true })),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');
    chooseFiles([fileOf('uno.pdf'), fileOf('dos.pdf')]);
    FakeXhr.all.forEach((x, i) => x.answer(200, { files: [{ fileName: x.fileName, accepted: true, documentId: `n${i + 1}` }] }));
    const panel = await screen.findByTestId('arconte-upload-panel');

    await vi.advanceTimersByTimeAsync(150_000);
    expect(within(panel).getAllByText('Aceptado · Leyendo con IA…')).toHaveLength(2);
    first = 'review';
    await vi.advanceTimersByTimeAsync(4100);
    expect(await within(panel).findByText('Listo · pasó a Revisión')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(within(panel).getByText('Aceptado · Leyendo con IA…')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(await within(panel).findByText('No se pudo leer: La lectura no terminó.')).toBeTruthy();
    const asked = f.count('POST', '/api/arconte/documents/states');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.count('POST', '/api/arconte/documents/states')).toBe(asked);
  });

  it('keeps the search, filters, order and page of the inbox when a file is accepted', async () => {
    seedNav('q=pampa&source=upload&supplier=Pampa&status=review&sort=totalAmount%3Adesc&page=2');
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) =>
        c.url.pathname === '/api/arconte/documents' && c.method === 'GET'
          ? json(listOf([DOCS[1]], { page: 2, total: 21 }))
          : undefined,
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000004');
    chooseFiles([fileOf('factura.pdf')]);
    FakeXhr.all[0].answer(200, { files: [{ fileName: 'factura.pdf', accepted: true, documentId: 'new' }] });
    await waitFor(() => expect(f.count('GET', '/api/arconte/documents')).toBeGreaterThan(1));

    const asked = f.last('GET', '/api/arconte/documents')?.url.searchParams;
    expect(Object.fromEntries(asked ?? [])).toMatchObject({
      q: 'pampa',
      source: 'upload',
      supplier: 'Pampa',
      status: 'review',
      sort: 'totalAmount:desc',
      page: '2',
    });
    expect((screen.getByLabelText('Buscar en registros') as HTMLInputElement).value).toBe('pampa');
    expect(screen.getByRole('button', { name: 'Quitar filtro de origen Subida' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quitar orden' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Revisión/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('turns a request failure into a rejection with the reason, and keeps the other files going', async () => {
    api([DOCS[2]]);
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');
    chooseFiles([fileOf('uno.pdf'), fileOf('dos.pdf')]);
    const panel = await screen.findByTestId('arconte-upload-panel');
    FakeXhr.all[0].answer(403, { statusCode: 403, code: 'FORBIDDEN', message: 'No tenés permisos para realizar esta acción.' });
    FakeXhr.all[1].answer(200, { files: [{ fileName: 'dos.pdf', accepted: true, documentId: 'x' }] });
    expect(await within(panel).findByText('Rechazado: No tenés permisos para realizar esta acción.')).toBeTruthy();
    expect(within(panel).getByText('Aceptado · Leyendo con IA…')).toBeTruthy();
  });

  it('takes files dropped on the zone and "+ Subir documentos" opens the picker', async () => {
    api([DOCS[2]]);
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000003');
    const input = screen.getByLabelText('Elegir documentos') as HTMLInputElement;
    const clicked = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('button', { name: '+ Subir documentos' }));
    expect(clicked).toHaveBeenCalled();

    fireEvent.drop(screen.getByTestId('arconte-dropzone'), { dataTransfer: { files: [fileOf('arrastrado.pdf')] } });
    expect(await screen.findByText('arrastrado.pdf')).toBeTruthy();
    expect(FakeXhr.all.map((x) => x.fileName)).toEqual(['arrastrado.pdf']);
  });
});
