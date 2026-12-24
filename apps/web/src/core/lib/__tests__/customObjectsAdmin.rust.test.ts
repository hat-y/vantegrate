// @vitest-environment node
//
// Black-box tests of customObjectsAdmin against the Rust admin API
// (/api/v1/admin/custom-objects/...). The real backServerFetch runs; only the
// network edge and the session cookie are faked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));

const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

const admin = await import('@/core/lib/customObjectsAdmin');
const { CustomObjectError } = await import('@/core/types/customObjects');

const A = '11111111-1111-7111-8111-111111111111';
const F = '22222222-2222-7222-8222-222222222222';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
function obj(extra: Record<string, unknown> = {}) {
  return {
    id: A,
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
    ...extra,
  };
}
function field(extra: Record<string, unknown> = {}) {
  return {
    id: F,
    objectId: A,
    apiName: 'site',
    label: 'Sitio',
    kind: 'link',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '',
    updatedAt: '',
    ...extra,
  };
}
const calls = () =>
  backendFetch.mock.calls.map((c) => ({
    path: c[1] as string,
    method: ((c[2] as { method?: string }).method ?? 'GET') as string,
    body: (c[2] as { body?: string }).body,
  }));

beforeEach(() => {
  backendFetch.mockReset();
});

describe('admin client hits /api/v1/admin/custom-objects', () => {
  it('lists every object, active and inactive, across pages', async () => {
    backendFetch.mockResolvedValueOnce(json({ items: [obj()], total: 2, page: 1, pageSize: 1 }));
    backendFetch.mockResolvedValueOnce(
      json({ items: [obj({ id: F, apiName: 'Old', isActive: false })], total: 2, page: 2, pageSize: 1 }),
    );
    const out = await admin.listAdminObjectsService();
    expect(out.map((o) => o.apiName)).toEqual(['Customer', 'Old']);
    expect(calls().map((c) => c.path)).toEqual([
      '/api/v1/admin/custom-objects/objects?includeInactive=true&pageSize=100&page=1',
      '/api/v1/admin/custom-objects/objects?includeInactive=true&pageSize=100&page=2',
    ]);
  });

  it('gets by api name on the admin path', async () => {
    backendFetch.mockResolvedValueOnce(json(obj()));
    await admin.getAdminObjectByApiNameService('Customer');
    expect(calls()[0]!.path).toBe('/api/v1/admin/custom-objects/objects/by-api-name/Customer');
  });

  it('lists the fields (all, no includeInactive) of the object id resolved from its api name', async () => {
    backendFetch.mockResolvedValueOnce(json(obj()));
    backendFetch.mockResolvedValueOnce(
      json({ items: [field(), field({ id: 'x', apiName: 'gone', isActive: false })], total: 2 }),
    );
    const out = await admin.listAdminFieldsService('Customer');
    expect(out).toHaveLength(2);
    expect(calls().map((c) => c.path)).toEqual([
      '/api/v1/admin/custom-objects/objects/by-api-name/Customer',
      `/api/v1/admin/custom-objects/objects/${A}/fields`,
    ]);
  });

  it('creates a field with POST /objects/:id/fields and only members Rust accepts', async () => {
    backendFetch.mockResolvedValueOnce(json(obj()));
    backendFetch.mockResolvedValueOnce(json(field(), 201));
    await admin.createFieldService('Customer', { apiName: 'site', label: 'Sitio', kind: 'link' });
    const [, create] = calls();
    expect(create).toMatchObject({
      path: `/api/v1/admin/custom-objects/objects/${A}/fields`,
      method: 'POST',
    });
    expect(Object.keys(JSON.parse(create!.body!)).sort()).toEqual(
      ['apiName', 'config', 'displayOrder', 'isIndexed', 'isUnique', 'kind', 'label', 'required'],
    );
  });

  it('field disable / restore and object disable / restore use the object id', async () => {
    backendFetch
      .mockResolvedValueOnce(json(obj()))
      .mockResolvedValueOnce(json(field({ isActive: false })))
      .mockResolvedValueOnce(json(obj()))
      .mockResolvedValueOnce(json(field()))
      .mockResolvedValueOnce(json(obj()))
      .mockResolvedValueOnce(json(obj({ isActive: false })))
      .mockResolvedValueOnce(json(obj()))
      .mockResolvedValueOnce(json(obj()));
    await admin.disableFieldService('Customer', F);
    await admin.restoreFieldService('Customer', F);
    await admin.disableObjectService('Customer');
    await admin.restoreObjectService('Customer');
    const posts = calls().filter((c) => c.method === 'POST');
    expect(posts.map((c) => c.path)).toEqual([
      `/api/v1/admin/custom-objects/objects/${A}/fields/${F}/disable`,
      `/api/v1/admin/custom-objects/objects/${A}/fields/${F}/restore`,
      `/api/v1/admin/custom-objects/objects/${A}/disable`,
      `/api/v1/admin/custom-objects/objects/${A}/restore`,
    ]);
  });

  it('decodes a problem+json 409 into a CustomObjectError with safe copy for an English detail', async () => {
    backendFetch.mockResolvedValueOnce(json(obj()));
    backendFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: 409, title: 'Conflict', detail: 'already disabled', code: 'FIELD_ALREADY_DISABLED', errors: [] }),
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    const err = await admin.disableFieldService('Customer', F).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomObjectError);
    expect(err).toMatchObject({ statusCode: 409, code: 'FIELD_ALREADY_DISABLED', message: 'La acción entra en conflicto con el estado actual. Recargá e intentá de nuevo.' });
  });

  it('an unknown object answers OBJECT_NOT_FOUND and sends no write', async () => {
    backendFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ status: 404, title: 'Not Found', detail: 'Object not found', code: 'OBJECT_NOT_FOUND', errors: [] }),
        { status: 404, headers: { 'content-type': 'application/problem+json' } },
      ),
    );
    await expect(admin.disableObjectService('Nope')).rejects.toMatchObject({ code: 'OBJECT_NOT_FOUND' });
    expect(calls().filter((c) => c.method === 'POST')).toEqual([]);
  });
});
