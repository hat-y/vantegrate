// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// Black-box tests of the Papelera de reciclaje of an object list (D66, L183):
// `?bin=1` lists the deleted rows through `?deleted=true`, Restaurar calls the
// restore route and drops the row, the entry is hidden without delete rights.
// The real customObjectsClient + backServerFetch + restore action run; only the
// network edge (backendFetch) is faked with typeshare-shaped payloads.
// ---------------------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import type { ObjectSchema, RecordDto } from '@vantegrate/api-types';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams('bin=1'),
}));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(true), dialog: null }),
}));
const toast = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast }),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity: vi.fn() }));

const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

import EntityList from '../EntityList';
import { readGrants } from './permissionTestUtils';
import { withPermissions } from './permissionTestUtils';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
}

function rec(id: string, name: string): RecordDto {
  return {
    id,
    objectId: 'obj-1',
    data: { Name: name },
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    deletedAt: undefined,
    ownerId: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

const schema: ObjectSchema = {
  object: {
    id: 'obj-1',
    apiName: 'Customer',
    isSystem: true,
    label: 'Cliente',
    pluralLabel: 'Clientes',
    isActive: true,
    version: 1,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    permissionResource: 'customer',
    owd: 'private',
  },
  fields: {
    total: 1,
    items: [
      {
        id: 'f1',
        objectId: 'obj-1',
        apiName: 'Name',
        label: 'Nombre',
        kind: 'text',
        required: false,
        isUnique: false,
        defaultValue: null,
        config: {},
        isIndexed: false,
        isActive: true,
        displayOrder: 1,
        version: 1,
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z',
        editable: true,
      },
    ],
  },
};

const SECOND = '2025-03-10T15:30:00Z';

function gone(id: string, name: string, deletedAt = SECOND): RecordDto {
  return { ...rec(id, name), deletedAt };
}

interface Backend {
  deleted: RecordDto[];
  restored: string[];
}

/** The bin list answers `deleted=true`; the live list answers one live row; restore is a 204. */
function fakeBackend(state: Backend, restoreStatus = 204) {
  backendFetch.mockImplementation(async (_t: unknown, path: string, init?: RequestInit) => {
    const url = new URL(path, 'http://x');
    if (url.pathname.endsWith('/schema')) return json(schema);
    if (url.pathname.endsWith('/restore')) {
      if (restoreStatus !== 204) {
        return json(
          { status: restoreStatus, code: 'RECORD_NOT_FOUND', title: 'x', detail: 'Record not found' },
          restoreStatus,
        );
      }
      state.restored.push(url.pathname.split('/').at(-2)!);
      state.deleted = state.deleted.filter((r) => r.id !== url.pathname.split('/').at(-2));
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/records')) {
      expect(init?.method ?? 'GET').toBe('GET');
      if (url.searchParams.get('deleted') === 'true') {
        return json({
          items: state.deleted,
          total: state.deleted.length,
          page: Number(url.searchParams.get('page') ?? 1),
          pageSize: Number(url.searchParams.get('pageSize') ?? 20),
        });
      }
      return json({ items: [rec('live-1', 'Viva')], total: 1, page: 1, pageSize: 20 });
    }
    return json({ status: 404, code: 'NOT_FOUND', detail: 'x', title: 'x' }, 404);
  });
}

function listCalls(): URL[] {
  return backendFetch.mock.calls
    .map((c) => new URL(c[1] as string, 'http://x'))
    .filter((u) => u.pathname.endsWith('/records'));
}

async function renderList(
  searchParams: Record<string, string>,
  props: { canDelete?: boolean } = {},
) {
  const jsx = await EntityList({
    grants: readGrants('Customer', ['Name']),
    objectKey: 'Customer',
    slug: 'customers',
    searchParams: Promise.resolve(searchParams),
    ...props,
  });
  return render(withPermissions(jsx as React.ReactElement, { canDelete: props.canDelete ?? true }));
}

beforeEach(() => {
  backendFetch.mockReset();
  toast.mockReset();
  cleanup();
});

describe('Papelera de reciclaje of an object list', () => {
  it('lists the deleted rows through deleted=true (offset) with name and deletion time', async () => {
    fakeBackend({ deleted: [gone('d1', 'Ana'), gone('d2', 'Beto')], restored: [] });
    await renderList({ bin: '1' });

    const [call] = listCalls();
    expect(call.searchParams.get('deleted')).toBe('true');
    expect(call.searchParams.get('legacy')).toBe('offset');
    expect(call.searchParams.get('page')).toBe('1');
    expect(call.searchParams.has('cursor')).toBe(false);
    expect(listCalls()).toHaveLength(1);

    expect(screen.getByRole('heading').textContent).toContain('Papelera de reciclaje');
    const rows = screen.getAllByTestId('recycle-bin-row');
    expect(rows.map((r) => within(r).getAllByRole('cell')[0].textContent)).toEqual(['Ana', 'Beto']);
    // 10-mar-2025 15:30 UTC is 12:30 in Buenos Aires.
    expect(within(rows[0]).getAllByRole('cell')[1].textContent).toMatch(/12:30/);
    expect(within(rows[0]).getByRole('button', { name: 'Restaurar' })).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Ana' })).toBeNull();
    expect(screen.getByTestId('recycle-bin-total').textContent).toBe(
      'Mostrando 1–2 de 2 registros eliminados',
    );
    expect(screen.getAllByText(/registros?\b/)).toHaveLength(1);
    expect(screen.getByTestId('recycle-bin-back').getAttribute('href')).toBe('/sellium/customers');
  });

  it('Restaurar calls the restore route for that row and removes it from the bin', async () => {
    const state: Backend = { deleted: [gone('d1', 'Ana'), gone('d2', 'Beto')], restored: [] };
    fakeBackend(state);
    await renderList({ bin: '1' });

    const ana = screen.getAllByTestId('recycle-bin-row')[0];
    fireEvent.click(within(ana).getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => expect(screen.getAllByTestId('recycle-bin-row')).toHaveLength(1));
    expect(state.restored).toEqual(['d1']);
    const restore = backendFetch.mock.calls.find((c) => String(c[1]).endsWith('/restore'))!;
    expect(restore[1]).toBe('/api/v1/objects/Customer/records/d1/restore');
    expect(restore[2].method).toBe('POST');
    expect(screen.getByText('Beto')).toBeDefined();
    expect(screen.queryByText('Ana')).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('keeps the row and reports the error when the restore fails', async () => {
    fakeBackend({ deleted: [gone('d1', 'Ana')], restored: [] }, 404);
    await renderList({ bin: '1' });
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })),
    );
    expect(screen.getAllByTestId('recycle-bin-row')).toHaveLength(1);
  });

  it('shows an empty message when nothing is deleted', async () => {
    fakeBackend({ deleted: [], restored: [] });
    await renderList({ bin: '1' });
    expect(screen.getByTestId('recycle-bin-empty').textContent).toBe('La papelera está vacía.');
    expect(screen.queryByRole('button', { name: 'Restaurar' })).toBeNull();
  });

  it('pages with page/pageSize and keeps bin=1 in the links', async () => {
    fakeBackend({
      deleted: Array.from({ length: 45 }, (_, i) => gone(`d${i}`, `N${i}`)),
      restored: [],
    });
    await renderList({ bin: '1', page: '2' });
    const [call] = listCalls();
    expect(call.searchParams.get('page')).toBe('2');
    const next = new URLSearchParams(screen.getByTestId('pagination-next').getAttribute('href')!);
    expect(next.get('bin')).toBe('1');
    expect(next.get('page')).toBe('3');
  });

  it('without delete rights shows no rows, no Restaurar and never asks the backend for the bin', async () => {
    fakeBackend({ deleted: [gone('d1', 'Ana')], restored: [] });
    await renderList({ bin: '1' }, { canDelete: false });
    expect(listCalls()).toHaveLength(0);
    expect(screen.getByTestId('recycle-bin-forbidden').textContent).toContain('No tenés permiso');
    expect(screen.queryByRole('button', { name: 'Restaurar' })).toBeNull();
    expect(screen.queryByText('Ana')).toBeNull();
  });
});

describe('Papelera entry on the list', () => {
  it('shows the Papelera de reciclaje link on the list and the list stays the live one', async () => {
    fakeBackend({ deleted: [gone('d1', 'Ana')], restored: [] });
    await renderList({});
    const link = screen.getByTestId('recycle-bin-link');
    expect(link.textContent).toBe('Papelera de reciclaje');
    expect(link.getAttribute('href')).toBe('?bin=1');
    expect(listCalls()[0].searchParams.has('deleted')).toBe(false);
    expect(screen.getByRole('link', { name: 'Viva' })).toBeDefined();
  });

  it('hides the entry without delete rights', async () => {
    fakeBackend({ deleted: [], restored: [] });
    await renderList({}, { canDelete: false });
    expect(screen.queryByTestId('recycle-bin-link')).toBeNull();
    expect(screen.getByRole('link', { name: 'Viva' })).toBeDefined();
  });
});
