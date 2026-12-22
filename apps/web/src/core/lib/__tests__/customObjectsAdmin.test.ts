// @vitest-environment node
//
// Tests for the server-side admin client (customObjectsAdmin.ts). Mocks
// backServerFetch so the URL/method/JSON contract is exercised byte-for-byte.
//
// The admin client calls the Rust admin API (backServerFetch adds /api/v1):
// /admin/custom-objects/objects[...]. Objects and fields are addressed by id,
// so apiName-based services first resolve the id by api name. The real-URL
// black-box checks live in customObjectsAdmin.rust.test.ts.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BackendError } from '@/core/lib/errors/userError';
import { CustomObjectError } from '@/core/types/customObjects';

const backServerFetch = vi.fn();

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: (...args: unknown[]) => backServerFetch(...args),
}));

const {
  listAdminObjectsService,
  listAdminFieldsService,
  createFieldService,
  disableFieldService,
  restoreFieldService,
  disableObjectService,
  restoreObjectService,
  getAdminObjectByApiNameService,
} = await import('@/core/lib/customObjectsAdmin');

function makeObject(overrides: Record<string, unknown> = {}) {
  return {
    id: 'obj-1',
    apiName: 'Customer',
    isSystem: false,
    label: 'Cliente',
    pluralLabel: 'Clientes',
    description: null,
    isActive: true,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeField(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'websiteUrl',
    label: 'Sitio web',
    kind: 'link',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listAdminObjectsService', () => {
  it('GET /objects (admin path) and unwraps {items} payload', async () => {
    backServerFetch.mockResolvedValueOnce({
      items: [makeObject()],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const result = await listAdminObjectsService();

    expect(result).toEqual([expect.objectContaining({ apiName: 'Customer' })]);
    expect(backServerFetch).toHaveBeenCalledTimes(1);
    expect(backServerFetch.mock.calls[0]![0]).toBe(
      '/admin/custom-objects/objects?includeInactive=true&pageSize=100&page=1',
    );
  });

  it('throws SCHEMA_VALIDATION when an item is missing apiName', async () => {
    backServerFetch.mockResolvedValueOnce([makeObject(), { id: 'obj-2' }]);
    await expect(listAdminObjectsService()).rejects.toMatchObject({
      code: 'SCHEMA_VALIDATION',
    });
  });
});

describe('getAdminObjectByApiNameService', () => {
  it('GETs the by-api-name sub-path', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject({ apiName: 'Order' }));
    const result = await getAdminObjectByApiNameService('Order');
    expect(result.apiName).toBe('Order');
    expect(backServerFetch.mock.calls[0]![0]).toBe('/admin/custom-objects/objects/by-api-name/Order');
  });
});

describe('listAdminFieldsService', () => {
  it('returns every field, disabled included', async () => {
    const allFields = [
      makeField({ id: 'f-1', apiName: 'websiteUrl', isActive: true }),
      makeField({ id: 'f-2', apiName: 'legacyField', isActive: false }),
    ];
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce({ items: allFields, total: 2 });

    const result = await listAdminFieldsService('Customer');
    expect(result).toHaveLength(2);
    expect(backServerFetch.mock.calls[1]![0]).toBe('/admin/custom-objects/objects/obj-1/fields');
  });

  it('accepts a flat array payload', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce([makeField()]);
    const result = await listAdminFieldsService('Customer');
    expect(result).toHaveLength(1);
  });

  it('rejects when a returned field has an unknown kind', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce([makeField({ kind: 'not-a-kind' })]);
    await expect(listAdminFieldsService('Order')).rejects.toMatchObject({
      code: 'SCHEMA_VALIDATION',
    });
  });

  it('accepts image and link kinds (matches backend enum)', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce([
      makeField({ id: 'f-1', apiName: 'photoUrl', kind: 'image' }),
      makeField({ id: 'f-2', apiName: 'homepage', kind: 'link' }),
    ]);
    const result = await listAdminFieldsService('Customer');
    expect(result.map((f) => f.kind)).toEqual(['image', 'link']);
  });
});

describe('createFieldService', () => {
  it('POSTs to /objects/:apiName/fields with the body', async () => {
    const created = makeField({ apiName: 'websiteUrl', label: 'Sitio web', kind: 'link' });
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(created);

    const result = await createFieldService('Customer', {
      apiName: 'websiteUrl',
      label: 'Sitio web',
      kind: 'link',
      required: true,
    });

    expect(result.kind).toBe('link');
    const [path, init] = backServerFetch.mock.calls[1]!;
    expect(path).toBe('/admin/custom-objects/objects/obj-1/fields');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body.apiName).toBe('websiteUrl');
    expect(body.kind).toBe('link');
    expect(body.required).toBe(true);
  });

  it('image kind serializes through unchanged', async () => {
    const created = makeField({ apiName: 'photoUrl', kind: 'image' });
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(created);

    await createFieldService('Product', {
      apiName: 'photoUrl',
      label: 'Imagen',
      kind: 'image',
    });

    const [, init] = backServerFetch.mock.calls[1]!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.kind).toBe('image');
  });
});

describe('disableFieldService / restoreFieldService', () => {
  it('disableFieldService POSTs to /disable', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(undefined);
    await disableFieldService('Customer', 'f-1');
    const [path, init] = backServerFetch.mock.calls[1]!;
    expect(path).toBe('/admin/custom-objects/objects/obj-1/fields/f-1/disable');
    expect(init?.method).toBe('POST');
  });

  it('restoreFieldService POSTs to /restore', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(undefined);
    await restoreFieldService('Customer', 'f-1');
    const [path, init] = backServerFetch.mock.calls[1]!;
    expect(path).toBe('/admin/custom-objects/objects/obj-1/fields/f-1/restore');
    expect(init?.method).toBe('POST');
  });
});

describe('disableObjectService / restoreObjectService', () => {
  it('disableObjectService POSTs to /disable', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(undefined);
    await disableObjectService('Customer');
    const [path, init] = backServerFetch.mock.calls[1]!;
    expect(path).toBe('/admin/custom-objects/objects/obj-1/disable');
    expect(init?.method).toBe('POST');
  });

  it('restoreObjectService POSTs to /restore', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockResolvedValueOnce(undefined);
    await restoreObjectService('Customer');
    const [path, init] = backServerFetch.mock.calls[1]!;
    expect(path).toBe('/admin/custom-objects/objects/obj-1/restore');
    expect(init?.method).toBe('POST');
  });
});

describe('error decode', () => {
  it('decodes a backend error envelope into CustomObjectError', async () => {
    backServerFetch.mockResolvedValueOnce(makeObject());
    backServerFetch.mockRejectedValueOnce(
      new BackendError(409, { code: 'FIELD_ALREADY_DISABLED', message: 'x' }),
    );
    await expect(disableFieldService('Customer', 'f-1')).rejects.toBeInstanceOf(
      CustomObjectError,
    );
  });
});
