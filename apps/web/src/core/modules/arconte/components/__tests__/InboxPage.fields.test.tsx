// @vitest-environment jsdom
// S5: «Exportar» writes every field of the document to the file, so it is disabled unless the
// person can read all of them (the backend answers 403 FIELD_PERMISSION otherwise).

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import InboxPage from '../InboxPage';
import { ADMIN_GRANTS, SETTINGS, installFetch, json, listOf, makeDoc, me, renderWithProviders } from './kit';
import { ARCONTE_FIELD_KEYS } from '@/core/setup/permissions/arconteFields';
import { resetNav } from './navMock';

vi.mock('next/navigation', () => import('./navMock'));

const DOCS = [makeDoc({ id: 'd', code: 'ARC-000002', status: 'approved' })];
const read = (keys: readonly string[]) => keys.map((k) => `arconte_documents.${k}:read`);

async function open(...grants: string[]) {
  installFetch(
    me(...grants),
    (c) => (c.url.pathname === '/api/arconte/settings' ? json(SETTINGS) : undefined),
    (c) => (c.url.pathname === '/api/arconte/documents' && c.method === 'GET' ? json(listOf(DOCS)) : undefined),
  );
  renderWithProviders(<InboxPage />);
  await screen.findByTestId('arconte-row-ARC-000002');
}
const EXPORT = 'tool.arconte_export:execute';
const exportar = () => screen.getByRole('button', { name: /Exportar aprobados/ }) as HTMLButtonElement;

beforeEach(() => resetNav());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Exportar gate', () => {
  it('is disabled with the reason when one field is not readable', async () => {
    await open('arconte_documents:read', EXPORT, ...read(ARCONTE_FIELD_KEYS.filter((k) => k !== 'cae')));
    await waitFor(() => expect(exportar().getAttribute('title')).toBe('Exportar escribe todos los campos: necesitás permiso de lectura sobre todos.'));
    expect(exportar().disabled).toBe(true);
  });

  it('is enabled with :read on all fields, or with :edit (which implies read)', async () => {
    await open('arconte_documents:read', EXPORT, ...read(ARCONTE_FIELD_KEYS));
    await waitFor(() => expect(exportar().disabled).toBe(false));
    cleanup();
    await open('arconte_documents:read', EXPORT, ...ARCONTE_FIELD_KEYS.map((k) => `arconte_documents.${k}:edit`));
    await waitFor(() => expect(exportar().disabled).toBe(false));
  });

  it('is not offered to setup:manage alone and is enabled for an administrator with its grants', async () => {
    await open('setup:manage');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: /^Exportar/ })).toBeNull();
    cleanup();
    await open(...ADMIN_GRANTS);
    await waitFor(() => expect(exportar().disabled).toBe(false));
  });
});
