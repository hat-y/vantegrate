// @vitest-environment jsdom
// sellium-records S20/T15: each action of Arconte is offered only to who holds the grant the server
// asks for (backend/tests/fixtures/sellium_arconte_routes.txt). Who only reads gets no control.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InboxPage from '../InboxPage';
import ReviewPage from '../ReviewPage';
import { ARCONTE_FIELD_KEYS } from '@/core/setup/permissions/arconteFields';
import type { ArconteDocument } from '../../lib/contract';
import { SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import { push, resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const READ = ['arconte_documents:read', ...ARCONTE_FIELD_KEYS.map((k) => `arconte_documents.${k}:read`)];
const EDIT = ['arconte_documents:edit', ...ARCONTE_FIELD_KEYS.map((k) => `arconte_documents.${k}:edit`)];
const APPROVE = 'tool.arconte_approve:execute';
const EXPORT = 'tool.arconte_export:execute';
const VOID = 'tool.arconte_void:execute';
const REREAD = 'tool.arconte_reprocess:execute';
const DELETE = 'arconte_documents:delete';
const READ_ONLY = 'Solo lectura: no tenés permiso para cambiar los datos de este documento.';

const line = { lineNumber: 1, code: 'AG', description: 'Aceite', quantity: '1.0000', unit: 'caja', unitPrice: '1.0000', vatRate: '21.00', amount: '1.00' };
const stuck = (over: Partial<ArconteDocument> = {}) =>
  makeDoc({ status: 'processing', processingStuck: true, ...over });

const button = (name: string | RegExp) => screen.queryByRole('button', { name });
/** Every action button of the screens, by its name. */
const ACTIONS = {
  upload: /Subir documentos/,
  export: /^Exportar/,
  save: /^Guardar/,
  approve: 'Aprobar',
  delete: 'Eliminar',
  void: 'Anular documento',
  reread: 'Releer',
} as const;
type Action = keyof typeof ACTIONS;
const offered = () => (Object.keys(ACTIONS) as Action[]).filter((a) => screen.queryAllByRole('button', { name: ACTIONS[a] }).length > 0);

async function inbox(grants: string[], docs: ArconteDocument[] = [makeDoc({ status: 'approved' })]) {
  const f = installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(docs)) : undefined),
  );
  renderWithProviders(<InboxPage />);
  if (docs.length) await screen.findByTestId('arconte-row-ARC-000147');
  else await screen.findByTestId('arconte-empty');
  // The grants arrive after the list may have: give them their turn.
  await waitFor(() => expect(f.count('GET', '/api/auth/me')).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 20));
  return f;
}

async function review(grants: string[], doc: ArconteDocument) {
  installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents/doc-1' ? json(doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: doc.code });
}

beforeEach(() => {
  resetNav();
  push.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Mesa de entrada: who only reads', () => {
  it('sees the documents and no way to change them', async () => {
    await inbox(READ, [makeDoc({ status: 'approved' }), stuck({ id: 'b', code: 'ARC-000002' })]);
    expect(offered()).toEqual([]);
    expect(screen.queryByTestId('arconte-dropzone')).toBeNull();
    expect(screen.queryByLabelText('Elegir documentos')).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.getByTestId('arconte-row-ARC-000002').textContent).toContain('La lectura no terminó');
  });

  it('is not told to upload when there is nothing', async () => {
    await inbox(READ, []);
    expect(screen.getByTestId('arconte-empty').textContent).toContain('Ampliá la búsqueda.');
    expect(screen.getByTestId('arconte-empty').textContent).not.toMatch(/subí/i);
  });
});

describe('Mesa de entrada: each grant offers its action', () => {
  it('arconte_documents:edit offers uploading and the drop area, nothing else', async () => {
    await inbox([...READ, 'arconte_documents:edit']);
    expect(offered()).toEqual(['upload']);
    expect(screen.getByTestId('arconte-dropzone')).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('tool.arconte_export offers exporting and ticking rows, nothing else', async () => {
    await inbox([...READ, EXPORT]);
    expect(offered()).toEqual(['export']);
    expect(screen.getByRole('checkbox', { name: 'Seleccionar ARC-000147 para exportar' })).toBeTruthy();
    expect(screen.queryByTestId('arconte-dropzone')).toBeNull();
  });

  it('Releer on a stuck row needs its grant and arconte_documents:edit', async () => {
    await inbox([...READ, REREAD], [stuck()]);
    expect(button('Releer')).toBeNull();
    cleanup();
    await inbox([...READ, ...EDIT, REREAD], [stuck()]);
    expect((button('Releer') as HTMLButtonElement).disabled).toBe(false);
  });

  it('who may upload is told to upload when there is nothing', async () => {
    await inbox([...READ, 'arconte_documents:edit'], []);
    expect(screen.getByTestId('arconte-empty').textContent).toContain('subí un documento');
  });

  it('shows no action while the permissions load', async () => {
    installFetch(
      (c) => (c.url.pathname === '/api/auth/me' ? new Promise<Response>(() => {}) : undefined),
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' ? json(listOf([makeDoc({ status: 'approved' })])) : undefined),
    );
    renderWithProviders(<InboxPage />);
    await screen.findByTestId('arconte-row-ARC-000147');
    expect(offered()).toEqual([]);
    expect(screen.queryByTestId('arconte-dropzone')).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });
});

describe('the document page: who only reads', () => {
  it.each(['review', 'validated', 'approved', 'exported', 'error'] as const)('has no action in %s', async (status) => {
    await review(READ, makeDoc({ status, lines: [line] }));
    expect(offered()).toEqual([]);
    expect(button('Usar calculado')).toBeNull();
  });

  it('is told once why nothing can be changed', async () => {
    await review(READ, makeDoc({ lines: [line] }));
    expect(screen.getAllByText(READ_ONLY)).toHaveLength(1);
    expect(document.querySelectorAll('[title^="Solo lectura"]')).toHaveLength(0);
  });

  it('has neither «Agregar renglón» nor «Quitar renglón»', async () => {
    await review(READ, makeDoc({ lines: [line] }));
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    expect(button('Agregar renglón')).toBeNull();
    expect(button('Quitar renglón 1')).toBeNull();
    expect(screen.queryByText(/podés corregirlo a mano/)).toBeNull();
  });

  it('is not invited to re-read a document that failed', async () => {
    await review(READ, makeDoc({ status: 'error' }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).not.toMatch(/releer|completar/i);
    expect(screen.getByTestId('to-resolve').textContent).not.toMatch(/releelo/i);
  });
});

describe('the document page: each grant offers its action', () => {
  const only = async (grants: string[], doc: ArconteDocument) => {
    await review([...READ, ...grants], doc);
    return offered();
  };

  it('editing offers saving', async () => {
    expect(await only(EDIT, makeDoc())).toEqual(['save']);
    expect(screen.queryByText(READ_ONLY)).toBeNull();
  });

  it('delete offers deleting', async () => {
    expect(await only([DELETE], makeDoc())).toEqual(['delete']);
  });

  it('approving offers approving', async () => {
    expect(await only([APPROVE], makeDoc())).toEqual(['approve']);
  });

  it('voiding offers voiding an exported document', async () => {
    expect(await only([VOID], makeDoc({ status: 'exported' }))).toEqual(['void']);
  });

  it('re-reading offers «Releer» only with editing too', async () => {
    expect(await only([REREAD], makeDoc())).toEqual([]);
    cleanup();
    expect(await only([...EDIT, REREAD], makeDoc())).toEqual(['save', 'reread']);
  });

  it('adding and removing lines needs «Renglones» to edit', async () => {
    await review([...READ, ...EDIT], makeDoc({ lines: [line] }));
    fireEvent.click(screen.getByRole('tab', { name: /Renglones/ }));
    expect(button('Agregar renglón')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByRole('button', { name: 'Quitar renglón 1' })).toBeTruthy();
  });
});
