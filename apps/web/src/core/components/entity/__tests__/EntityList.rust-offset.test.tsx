// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// Black-box tests of EntityList against the Rust list contract (S32): offset
// pagination (page/pageSize/total) by default, cursor page only for search.
// The real customObjectsClient + backServerFetch run; only the network edge
// (backendFetch) is faked with typeshare-shaped payloads.
// ---------------------------------------------------------------------------

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

/** Route the fake by path; `onList` answers the records list route. */
function fakeBackend(onList: (url: URL) => Response) {
  backendFetch.mockImplementation(async (_t: unknown, path: string) => {
    const url = new URL(path, 'http://x');
    if (url.pathname.endsWith('/schema')) return json(schema);
    if (url.pathname.endsWith('/records')) return onList(url);
    return json({ status: 404, code: 'NOT_FOUND', detail: 'x', title: 'x' }, 404);
  });
}

function listCalls(): URL[] {
  return backendFetch.mock.calls
    .map((c) => new URL(c[1] as string, 'http://x'))
    .filter((u) => u.pathname.endsWith('/records'));
}

async function renderList(searchParams: Record<string, string>) {
  const jsx = await EntityList({
    grants: readGrants('Customer', ['Name']),
    objectKey: 'Customer',
    slug: 'customers',
    searchParams: Promise.resolve(searchParams),
  });
  return render(withPermissions(jsx as React.ReactElement));
}

beforeEach(() => {
  backendFetch.mockReset();
  cleanup();
});

describe('EntityList on the Rust list contract', () => {
  it('requests page 2 with legacy=offset and shows the total with prev/next', async () => {
    fakeBackend(() =>
      json({ items: [rec('r21', 'Ana'), rec('r22', 'Beto')], total: 45, page: 2, pageSize: 20 }),
    );
    await renderList({ page: '2', legacy: 'offset' });

    const [call] = listCalls();
    expect(call.searchParams.get('legacy')).toBe('offset');
    expect(call.searchParams.get('page')).toBe('2');
    expect(call.searchParams.get('pageSize')).toBe('20');
    expect(call.searchParams.has('cursor')).toBe(false);

    expect(screen.getByRole('link', { name: 'Ana' })).toBeDefined();
    expect(screen.getByTestId('entity-list-total').textContent).toBe(
      'Página 2 de 3 · 45 registros en total',
    );
    expect(screen.getByTestId('pagination').getAttribute('data-mode')).toBe('legacy');
    const prev = screen.getByTestId('pagination-prev').getAttribute('href')!;
    const next = screen.getByTestId('pagination-next').getAttribute('href')!;
    expect(new URLSearchParams(prev).get('page')).toBeNull(); // page 1 is implicit
    expect(new URLSearchParams(prev).get('legacy')).toBe('offset');
    expect(new URLSearchParams(next).get('page')).toBe('3');
  });

  it('with no URL state defaults to offset page 1 (no cursor request)', async () => {
    fakeBackend(() => json({ items: [rec('r1', 'Ana')], total: 1, page: 1, pageSize: 20 }));
    await renderList({});
    const [call] = listCalls();
    expect(call.searchParams.get('legacy')).toBe('offset');
    expect(call.searchParams.get('page')).toBe('1');
    expect(screen.getByTestId('entity-list-total').textContent).toBe(
      'Página 1 de 1 · 1 registro en total',
    );
  });

  it('search returns rows through the cursor page and next carries the cursor without legacy', async () => {
    fakeBackend(() =>
      json({ items: [rec('r1', 'Ana Gómez')], nextCursor: 'c2', pageSize: 20 }),
    );
    await renderList({ q: 'ana', legacy: 'offset', page: '3' });

    const [call] = listCalls();
    expect(call.searchParams.get('q')).toBe('ana');
    expect(call.searchParams.has('legacy')).toBe(false);
    expect(call.searchParams.has('page')).toBe(false);
    expect(screen.getByRole('link', { name: 'Ana Gómez' })).toBeDefined();
    expect(screen.getByTestId('pagination').getAttribute('data-mode')).toBe('cursor');
    const next = new URLSearchParams(
      screen.getByTestId('pagination-next').getAttribute('href')!,
    );
    expect(next.get('cursor')).toBe('c2');
    expect(next.get('q')).toBe('ana');
    expect(next.has('legacy')).toBe(false);
    expect(next.has('page')).toBe(false);
  });

  it('an unstable cursor sort during search retries without the sort and keeps q', async () => {
    let n = 0;
    fakeBackend(() => {
      n += 1;
      if (n === 1) {
        return json(
          {
            type: 'about:blank',
            title: 'Unprocessable',
            status: 422,
            detail: 'Field "Name" cannot be used as a cursor sort key',
            instance: '/x',
            traceId: 't',
            errors: [],
            code: 'CURSOR_UNSTABLE_SORT',
          },
          422,
        );
      }
      return json({ items: [rec('r1', 'Ana')], nextCursor: null, pageSize: 20 });
    });
    await renderList({ q: 'ana', sort: 'Name' });
    const calls = listCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].searchParams.get('q')).toBe('ana');
    expect(calls[1].searchParams.has('legacy')).toBe(false);
    expect(calls[1].searchParams.has('sort')).toBe(false);
    expect(screen.getByRole('link', { name: 'Ana' })).toBeDefined();
  });
});
