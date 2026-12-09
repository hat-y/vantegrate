// @vitest-environment node
//
// loadRelatedListsForRecord against the Rust data plane (/api/v1): the object
// discovery list is paged (pageSize cap 100), related rows use the offset
// envelope, and records / schemas missing fields the caller cannot read (FLS,
// S28) still produce a list. Network edge faked; backServerFetch is real.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));
const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

const { loadRelatedListsForRecord } = await import('@/core/lib/registry/loadRelatedLists');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const obj = (apiName: string, id: string) => ({
  id,
  apiName,
  isSystem: false,
  label: apiName,
  pluralLabel: `${apiName}s`,
  isActive: true,
  version: 1,
  createdAt: '',
  updatedAt: '',
  permissionResource: apiName.toLowerCase(),
  owd: 'private',
});
const field = (apiName: string, kind: string, order: number, config: unknown = {}) => ({
  id: `f-${apiName}`,
  objectId: 'o2',
  apiName,
  label: apiName,
  kind,
  required: false,
  isUnique: false,
  defaultValue: null,
  config,
  isIndexed: false,
  isActive: true,
  displayOrder: order,
  version: 1,
  createdAt: '',
  updatedAt: '',
  editable: true,
});

function route(url: URL): Response {
  const p = url.pathname;
  if (p === '/api/v1/objects') {
    return url.searchParams.get('page') === '1'
      ? json({ items: [obj('Customer', 'o1')], total: 2, page: 1, pageSize: 100 })
      : json({ items: [obj('Contact', 'o2')], total: 2, page: 2, pageSize: 100 });
  }
  if (p === '/api/v1/objects/Customer/schema') {
    return json({ object: obj('Customer', 'o1'), fields: { items: [], total: 0 } });
  }
  if (p === '/api/v1/objects/Contact/schema') {
    // The caller cannot read Contact.phone: it is not in the schema at all.
    return json({
      object: obj('Contact', 'o2'),
      fields: {
        total: 2,
        items: [
          field('Name', 'text', 1),
          field('customerId', 'lookup', 2, { objectApiName: 'Customer' }),
        ],
      },
    });
  }
  if (p === '/api/v1/objects/Contact/records') {
    return json({
      items: [
        { id: 'c1', objectId: 'o2', data: { customerId: 'cust-1' }, createdAt: '', updatedAt: '' },
      ],
      total: 7,
      page: 1,
      pageSize: 10,
    });
  }
  if (p === '/api/v1/objects/Customer/records') {
    return json({ items: [], total: 0, page: 1, pageSize: 100 });
  }
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  backendFetch.mockReset();
  backendFetch.mockImplementation(async (_s: unknown, path: string) =>
    route(new URL(path, 'http://x')),
  );
});

describe('loadRelatedListsForRecord (Rust)', () => {
  it('pages the object list, reads the child with legacy=offset and keeps Rust total', async () => {
    const lists = await loadRelatedListsForRecord('Customer', 'cust-1');
    const paths = backendFetch.mock.calls.map((c) => c[1] as string);
    expect(paths).toContain('/api/v1/objects?pageSize=100&page=1');
    expect(paths).toContain('/api/v1/objects?pageSize=100&page=2');
    const childCall = new URL(
      paths.find((p) => p.startsWith('/api/v1/objects/Contact/records?'))!,
      'http://x',
    );
    expect(childCall.searchParams.get('legacy')).toBe('offset');
    expect(childCall.searchParams.get('filter[customerId]')).toBe('cust-1');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.definition.childObjectApiName).toBe('Contact');
    expect(lists[0]!.total).toBe(7);
  });

  it('renders a related row that lacks the (unreadable) Name and phone fields', async () => {
    const lists = await loadRelatedListsForRecord('Customer', 'cust-1');
    expect(lists[0]!.items.map((r) => r.id)).toEqual(['c1']);
    expect(lists[0]!.columns.map((c) => c.apiName)).not.toContain('phone');
    expect(lists[0]!.loadError).toBeUndefined();
  });
});
