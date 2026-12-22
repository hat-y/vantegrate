// @vitest-environment jsdom
// S5: the review screen locks every field by what the person's grants say
// (`arconte_documents.<apiName>:read|edit`; closed by default, `setup:manage` passes nothing),
// «Releer» needs edit on all, and a refused save says which fields. Only fetch is faked.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import ReviewPage from '../ReviewPage';
import OriginalPreview from '../OriginalPreview';
import type { ArconteDocument } from '../../lib/contract';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, makeDoc, me, renderWithProviders } from './kit';
import { ARCONTE_FIELD_KEYS } from '@/core/setup/permissions/arconteFields';
import { push, resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const DOC_PATH = '/api/arconte/documents/doc-1';
const OBJECT_EDIT = 'arconte_documents:edit';
const edit = (...keys: string[]) => keys.map((k) => `arconte_documents.${k}:edit`);
const read = (...keys: string[]) => keys.map((k) => `arconte_documents.${k}:read`);
const ALL_EDIT = edit(...ARCONTE_FIELD_KEYS);
const REREAD = 'tool.arconte_reprocess:execute';

async function open(doc: ArconteDocument, ...grants: string[]) {
  const f = installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: doc.code });
  return f;
}
const field = (key: string) => document.getElementById(`f-${key}`) as HTMLInputElement;
const releer = () => screen.getByRole('button', { name: 'Releer' }) as HTMLButtonElement;

beforeEach(() => {
  resetNav();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('fields locked by the person\'s grants', () => {
  it('edits only what has :edit; a field with only :read is shown but locked', async () => {
    await open(makeDoc(), OBJECT_EDIT, ...edit('supplierName', 'currency'), ...read('totalAmount'));
    expect(field('supplierName').disabled).toBe(false);
    expect(field('currency').disabled).toBe(false);
    expect(field('totalAmount').disabled).toBe(true);
    expect(field('totalAmount').value).toBe('1.210,00');
    expect(field('cae').disabled).toBe(true);
    expect(field('supplierName').value).toBe('Distribuidora Pampa Norte S.R.L.');
  });

  it('is closed by default: the object :edit alone opens no field', async () => {
    await open(makeDoc(), OBJECT_EDIT);
    expect(document.querySelectorAll('input[value="Sin acceso"]').length).toBeGreaterThan(10);
    expect(document.querySelectorAll('input:not([disabled]), select:not([disabled])')).toHaveLength(0);
  });

  it('field :edit without the object :edit stays locked (the backend needs both)', async () => {
    await open(makeDoc(), ...ALL_EDIT);
    expect(field('supplierName').disabled).toBe(true);
  });

  it('setup:manage alone opens nothing', async () => {
    await open(makeDoc(), 'setup:manage');
    expect(document.querySelectorAll('input[value="Sin acceso"]').length).toBeGreaterThan(10);
    expect(document.querySelectorAll('input:not([disabled]), select:not([disabled])')).toHaveLength(0);
    expect(releer().disabled).toBe(true);
  });

  it('an administrator opens everything with the grants of its set', async () => {
    await open(makeDoc(), ...ADMIN_GRANTS);
    expect(field('supplierName').disabled).toBe(false);
    expect(field('totalAmount').disabled).toBe(false);
    expect(releer().disabled).toBe(false);
  });

  it('shows «Sin acceso» instead of a value the backend hid (null) and never as empty', async () => {
    await open(
      makeDoc({ supplierName: null as never, fieldConfidence: {} }),
      OBJECT_EDIT,
      ...edit('totalAmount'),
    );
    const box = field('supplierName');
    expect(box.value).toBe('Sin acceso');
    expect(box.disabled).toBe(true);
    const wrapper = box.closest('[data-field]') as HTMLElement;
    expect(within(wrapper).queryByText('vacío')).toBeNull();
    expect(field('totalAmount').value).toBe('1.210,00');
  });

  it('does not show the amount reconciliation as broken when the amounts are hidden', async () => {
    await open(
      makeDoc({ netAmount: null as never, vatAmount: null as never, nonTaxedAmount: null as never, perceptionsAmount: null as never }),
      OBJECT_EDIT,
      ...edit('totalAmount', 'currency'),
    );
    expect(screen.getByTestId('difference').getAttribute('data-state')).toBe('na');
  });

  it('locks and hides the lines by the grants of «Renglones»', async () => {
    const line = { lineNumber: 1, code: 'AG', description: 'Aceite', quantity: '1.0000', unit: 'caja', unitPrice: '1.0000', vatRate: '21.00', amount: '1.00' };
    const doc = makeDoc({ lines: [line] });
    await open(doc, OBJECT_EDIT, ...edit('supplierName'), ...read('lines'));
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    expect((screen.getByLabelText('Descripción, renglón 1') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Agregar renglón' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    await open(makeDoc({ lines: null as never }), OBJECT_EDIT, ...edit('supplierName'));
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    expect(screen.getByText('Sin acceso a los renglones.')).toBeTruthy();
    expect(screen.queryByLabelText('Descripción, renglón 1')).toBeNull();
  });
});

describe('Releer', () => {
  it('is disabled with the reason unless the person edits every field and holds Releer', async () => {
    await open(makeDoc(), OBJECT_EDIT, ...edit(...ARCONTE_FIELD_KEYS.filter((k) => k !== 'cae')));
    expect(releer().disabled).toBe(true);
    expect(releer().getAttribute('title')).toBe('Releer reemplaza todos los campos: necesitás el permiso de Releer y de edición sobre todos.');
  });

  it('stays disabled with :edit on all 21 fields but without the Releer grant', async () => {
    await open(makeDoc(), OBJECT_EDIT, ...ALL_EDIT);
    expect(releer().disabled).toBe(true);
    expect(releer().getAttribute('title')).toBe('Releer reemplaza todos los campos: necesitás el permiso de Releer y de edición sobre todos.');
  });

  it('is disabled with the reason when the organization switched it off, whatever the grants', async () => {
    const f = installFetch(
      me(OBJECT_EDIT, REREAD, ...ALL_EDIT),
      (c) =>
        c.url.pathname === '/api/arconte/settings'
          ? json({ ...SETTINGS, features: { Reread: false } })
          : undefined,
      (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(makeDoc()) : undefined),
    );
    renderWithProviders(<ReviewPage id="doc-1" />);
    await screen.findByRole('heading', { level: 1, name: 'ARC-000147' });
    await waitFor(() =>
      expect(releer().getAttribute('title')).toBe('Releer está desactivado para tu organización.'),
    );
    expect(releer().disabled).toBe(true);
    fireEvent.click(releer());
    expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(0);
  });

  it('is enabled with :edit on all 21 fields and the Releer grant, and reprocesses', async () => {
    const f = installFetch(
      me(OBJECT_EDIT, REREAD, ...ALL_EDIT),
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) =>
        c.url.pathname === `${DOC_PATH}/reprocess` && c.method === 'POST'
          ? json(makeDoc({ status: 'processing', validation: [], alerts: [] }))
          : undefined,
      (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(makeDoc()) : undefined),
    );
    renderWithProviders(<ReviewPage id="doc-1" />);
    await screen.findByRole('heading', { level: 1, name: 'ARC-000147' });
    expect(releer().disabled).toBe(false);
    expect(releer().getAttribute('title')).toBeNull();
    expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(0);

    fireEvent.click(releer());
    await screen.findByText('Arconte está leyendo el documento… Los datos extraídos aparecen en unos segundos.');
    expect(f.count('POST', `${DOC_PATH}/reprocess`)).toBe(1);
    expect(f.last('POST', `${DOC_PATH}/reprocess`)?.body).toEqual({});
  });
});

describe('a refused save (403 FIELD_PERMISSION)', () => {
  it('names the fields that were refused, with their labels, not a generic error', async () => {
    const f = installFetch(
      me(...ADMIN_GRANTS),
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(makeDoc()) : undefined),
      (c) =>
        c.url.pathname === DOC_PATH && c.method === 'PATCH'
          ? json(
              {
                statusCode: 403,
                code: 'FIELD_PERMISSION',
                message: 'No tenés permiso para editar algunos campos.',
                errors: [
                  { pointer: '/totalAmount', detail: 'Sin permiso de edición.' },
                  { pointer: '/lines', detail: 'Sin permiso de edición.' },
                ],
              },
              403,
            )
          : undefined,
    );
    renderWithProviders(<ReviewPage id="doc-1" />);
    await screen.findByRole('heading', { level: 1, name: 'ARC-000147' });
    fireEvent.change(field('totalAmount'), { target: { value: '1300,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(f.count('PATCH', DOC_PATH)).toBe(1));
    await screen.findByText('No tenés permiso sobre estos campos');
    const text = screen.getByText(/^No se guardó:/).textContent ?? '';
    expect(text).toContain('Total leído');
    expect(text).toContain('Renglones');
    expect(text).not.toContain('/totalAmount');
    expect(text).not.toContain('Ocurrió un error');
    // the edit stays in the form so nothing typed is lost
    expect(field('totalAmount').value).toBe('1300,00');
  });
});

describe('the original file (decision L9: only whoever reads all fields)', () => {
  const ORIGINAL = 'Sin acceso al archivo original';

  it('shows «Sin acceso al archivo original» and no viewer or link when one field is not readable', async () => {
    const f = await open(makeDoc(), ...read(...ARCONTE_FIELD_KEYS.filter((k) => k !== 'cae')));
    expect(await screen.findByText(ORIGINAL)).toBeTruthy();
    expect(screen.queryByTitle('Documento original ARC-000147')).toBeNull();
    expect(screen.queryByRole('link', { name: /Abrir archivo/ })).toBeNull();
    expect(f.calls.some((c) => c.url.pathname.endsWith('/file'))).toBe(false);
    // The source footer is not a field: it stays.
    expect(screen.getByText(/Origen:/)).toBeTruthy();
  });

  it('is not a refusal while the permissions are still loading', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    renderWithProviders(<OriginalPreview doc={makeDoc()} />);
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Cargando el archivo original…');
    expect(screen.queryByRole('link', { name: /Abrir archivo/ })).toBeNull();
  });

  it('shows the viewer when every field is readable', async () => {
    await open(makeDoc(), ...read(...ARCONTE_FIELD_KEYS));
    const frame = (await screen.findByTitle('Documento original ARC-000147')) as HTMLIFrameElement;
    expect(screen.queryByText(ORIGINAL)).toBeNull();
    expect(frame.getAttribute('src')).toBe('/api/arconte/documents/doc-1/file');
    expect(screen.getByRole('link', { name: /Abrir archivo/ })).toBeTruthy();
  });

  it('setup:manage alone does not see the viewer; an administrator with its grants does', async () => {
    await open(makeDoc(), 'setup:manage');
    expect(await screen.findByText(ORIGINAL)).toBeTruthy();
    expect(screen.queryByTitle('Documento original ARC-000147')).toBeNull();
    cleanup();
    await open(makeDoc(), ...ADMIN_GRANTS);
    expect(await screen.findByTitle('Documento original ARC-000147')).toBeTruthy();
  });
});
