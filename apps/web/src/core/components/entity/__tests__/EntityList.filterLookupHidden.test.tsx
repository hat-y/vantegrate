// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// Filter panel lookup options when the reference column is hidden (L181):
// the options are loaded when the user picks the field in the panel, never
// for hidden columns on page load. The real customObjectsClient + server
// action run; only the network edge (backendFetch) is faked.
// ---------------------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { RecordDto } from '@vantegrate/api-types';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(true), dialog: null }),
}));
vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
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


function field(id: string, apiName: string, label: string, kind: string, config: object = {}, order = 1) {
  return {
    id, objectId: 'obj-1', apiName, label, kind, required: false, isUnique: false,
    defaultValue: null, config, isIndexed: false, isActive: true, displayOrder: order,
    version: 1, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z', editable: true,
  };
}

const schema = {
  object: {
    id: 'obj-1', apiName: 'Product', isSystem: true, label: 'Producto', pluralLabel: 'Productos',
    isActive: true, version: 1, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
    permissionResource: 'product', owd: 'private',
  },
  fields: {
    total: 2,
    items: [
      field('f1', 'Name', 'Nombre', 'text', {}, 1),
      field('f2', 'familyId', 'Categoría', 'lookup', { objectApiName: 'Category' }, 2),
    ],
  },
};

function fakeBackend() {
  backendFetch.mockImplementation(async (_t: unknown, path: string) => {
    const url = new URL(path, 'http://x');
    if (url.pathname.includes('/objects/Category/records')) {
      return json({
        items: [rec('cat-a', 'Categoria A'), rec('cat-b', 'Categoria B')],
        total: 2, page: 1, pageSize: 50,
      });
    }
    if (url.pathname.endsWith('/objects/Product/schema')) return json(schema);
    if (url.pathname.endsWith('/objects/Product/records')) {
      return json({ items: [rec('p1', 'Mesa')], total: 1, page: 1, pageSize: 20 });
    }
    return json({ status: 404, code: 'NOT_FOUND', detail: 'x', title: 'x' }, 404);
  });
}

function categoryCalls(): number {
  return backendFetch.mock.calls.filter((c) =>
    String(c[1]).includes('/objects/Category/records'),
  ).length;
}

beforeEach(() => {
  backendFetch.mockReset();
  cleanup();
});

describe('EntityList filter panel with a hidden reference column', () => {
  it('loads the options when the field is picked, not on page load', async () => {
    fakeBackend();
    const jsx = await EntityList({
      grants: readGrants('Product', ['Name', 'familyId']),
      objectKey: 'Product',
      slug: 'products',
      searchParams: Promise.resolve({ fields: 'Name' }),
    });
    render(withPermissions(jsx as React.ReactElement));
    expect(categoryCalls()).toBe(0);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    expect(categoryCalls()).toBe(0);
    fireEvent.change(screen.getByLabelText(/^Campo de la condición/), {
      target: { value: 'familyId' },
    });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Categoria A' })).toBeDefined();
    });
    expect(screen.getByRole('option', { name: 'Categoria B' })).toBeDefined();
    expect(screen.getByLabelText(/^Valor de Categoría/).tagName).toBe('SELECT');
    expect(categoryCalls()).toBe(1);

    // Picking another field and back does not refetch.
    fireEvent.change(screen.getByLabelText(/^Campo de la condición/), { target: { value: 'Name' } });
    fireEvent.change(screen.getByLabelText(/^Campo de la condición/), { target: { value: 'familyId' } });
    expect(categoryCalls()).toBe(1);
  });

  it('a failing lookup leaves the panel usable with a plain input', async () => {
    fakeBackend();
    const base = backendFetch.getMockImplementation()!;
    backendFetch.mockImplementation(async (t: unknown, path: string) =>
      String(path).includes('/objects/Category/records')
        ? json({ status: 500, code: 'X', detail: 'x', title: 'x' }, 500)
        : base(t, path),
    );
    const jsx = await EntityList({
      grants: readGrants('Product', ['Name', 'familyId']),
      objectKey: 'Product',
      slug: 'products',
      searchParams: Promise.resolve({ fields: 'Name' }),
    });
    render(withPermissions(jsx as React.ReactElement));
    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.change(screen.getByLabelText(/^Campo de la condición/), { target: { value: 'familyId' } });
    await waitFor(() => expect(categoryCalls()).toBe(1));
    expect(screen.getByLabelText(/^Valor de Categoría/).tagName).toBe('INPUT');
  });
});
