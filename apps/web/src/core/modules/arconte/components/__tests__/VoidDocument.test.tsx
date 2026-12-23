// @vitest-environment jsdom
// An exported document is voided, never deleted: what the review screen and the inbox offer, the
// request that voids it and what a voided document shows.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import InboxPage from '../InboxPage';
import ReviewPage from '../ReviewPage';
import type { ArconteDocument } from '../../lib/contract';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const DOC_PATH = '/api/arconte/documents/doc-1';
const VOIDER = [...ADMIN_GRANTS, 'tool.arconte_void:execute'];

const voided = (over: Partial<ArconteDocument> = {}) =>
  makeDoc({
    status: 'voided',
    voidedAt: '2026-06-20T15:00:00Z',
    voidedBy: '01900000-0000-7000-8000-000000000001',
    voidedByName: 'Ana Pérez',
    voidReason: 'Se cargó dos veces',
    ...over,
  });

async function open(doc: ArconteDocument, grants: string[] = VOIDER) {
  const server = { doc };
  const f = installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => {
      if (c.url.pathname !== `${DOC_PATH}/void`) return undefined;
      server.doc = voided();
      return json(server.doc);
    },
    (c) => (c.url.pathname === DOC_PATH && c.method === 'GET' ? json(server.doc) : undefined),
  );
  renderWithProviders(<ReviewPage id="doc-1" />);
  await screen.findByRole('heading', { level: 1, name: doc.code });
  return f;
}

const button = (name: string) => screen.queryByRole('button', { name });

beforeEach(() => resetNav());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the review screen of an exported document', () => {
  it('offers «Anular documento» and neither «Eliminar» nor «Releer»', async () => {
    await open(makeDoc({ status: 'exported' }));
    expect(button('Anular documento')).toBeTruthy();
    expect(button('Eliminar')).toBeNull();
    expect(button('Releer')).toBeNull();
  });

  it('does not offer to void without the grant', async () => {
    await open(makeDoc({ status: 'exported' }), ADMIN_GRANTS);
    expect(button('Anular documento')).toBeNull();
    expect(button('Eliminar')).toBeNull();
  });

  it.each(['review', 'approved', 'error'] as const)('offers to delete, not to void, in %s', async (status) => {
    await open(makeDoc({ status }));
    expect(button('Eliminar')).toBeTruthy();
    expect(button('Anular documento')).toBeNull();
  });

  it('asks for the reason in a modal, sends it trimmed and shows the voided document', async () => {
    const f = await open(makeDoc({ status: 'exported' }));
    fireEvent.click(button('Anular documento') as HTMLElement);
    const dialog = screen.getByRole('dialog');
    const description = document.getElementById(dialog.getAttribute('aria-describedby') as string);
    expect(description?.textContent).toBe(
      'Queda guardado, pero deja de sumar en los totales. En tu sistema contable tenés que anularlo aparte.',
    );
    const reason = within(dialog).getByLabelText('Motivo') as HTMLTextAreaElement;
    const confirm = within(dialog).getByRole('button', { name: 'Anular documento' }) as HTMLButtonElement;
    expect(reason.maxLength).toBe(500);
    expect(confirm.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: '   ' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(reason, { target: { value: '  Se cargó dos veces ' } });
    fireEvent.click(confirm);

    await screen.findByText('Anulado por Ana Pérez el 20/06/2026');
    expect(f.last('POST', `${DOC_PATH}/void`)?.body).toEqual({ reason: 'Se cargó dos veces' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('a voided document', () => {
  it('says who, when and why, and offers no action on it', async () => {
    await open(voided());
    expect(screen.getByText('Anulado por Ana Pérez el 20/06/2026')).toBeTruthy();
    expect(screen.getByText('Motivo: Se cargó dos veces')).toBeTruthy();
    for (const name of ['Aprobar', 'Eliminar', 'Releer', 'Anular documento']) expect(button(name)).toBeNull();
    expect(screen.queryByText('Listo para aprobar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect((document.getElementById('f-supplierName') as HTMLInputElement).disabled).toBe(true);
  });

  // 22:00 in Buenos Aires is already the next day in UTC.
  it('dates the approval and the voiding in Buenos Aires', async () => {
    const lateEvening = new Date(Date.UTC(2026, 5, 21, 1, 0)).toISOString();
    await open(voided({ approvedAt: lateEvening, voidedAt: lateEvening }));
    expect(screen.getByText('Aprobado el 20/06/2026')).toBeTruthy();
    expect(screen.getByText('Anulado por Ana Pérez el 20/06/2026')).toBeTruthy();
  });

  it('is found with the «Anulado» filter of the inbox and cannot be picked for export', async () => {
    const f = installFetch(
      (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
      (c) => (c.url.pathname === '/api/arconte/documents' ? json(listOf([voided()])) : undefined),
    );
    renderWithProviders(<InboxPage />);
    const row = await screen.findByTestId('arconte-row-ARC-000147');
    expect(within(row).getByText('Anulado')).toBeTruthy();
    expect(within(row).queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Anulado\s*1$/ }));
    await waitFor(() =>
      expect(f.last('GET', '/api/arconte/documents')?.url.searchParams.get('status')).toBe('voided'),
    );
  });
});
