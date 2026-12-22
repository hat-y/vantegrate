// @vitest-environment node
//
// Black-box tests of customObjectsClient against the Rust data plane
// (/api/v1/objects...). The real backServerFetch runs; only the network edge
// (backendFetch) and the session cookie are faked, with typeshare-shaped
// payloads (RecordDto, ObjectList, ObjectSchema, Problem).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObjectList, ObjectSchema, Problem, RecordDto } from '@vantegrate/api-types';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

const {
  listRecords,
  getRecord,
  createRecord,
  patchRecord,
  listObjects,
  listFields,
  getLookupOptions,
  deriveRecordLabel,
} = await import('@/core/lib/customObjectsClient');
const { CustomObjectError } = await import('@/core/types/customObjects');

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function problem(status: number, code: string, detail: string, errors: Problem['errors'] = []): Response {
  const body: Problem = {
    type: 'about:blank',
    title: 'Error',
    status,
    detail,
    instance: '/x',
    traceId: 't',
    errors,
    code,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}

function rec(id: string, data: Record<string, unknown>): RecordDto {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    deletedAt: undefined,
    ownerId: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

function lastCall(): { path: string; init: { method?: string; body?: string } } {
  const call = backendFetch.mock.calls.at(-1)!;
  return { path: call[1] as string, init: call[2] };
}

beforeEach(() => {
  backendFetch.mockReset();
});

describe('listRecords (Rust, S32 offset default)', () => {
  it('defaults to legacy=offset, maps rows and keeps the total as Rust returns it', async () => {
    backendFetch.mockResolvedValueOnce(
      json({
        items: [rec('r1', { Name: 'Ana' }), rec('r2', { Name: 'Beto' })],
        total: 42,
        page: 2,
        pageSize: 10,
      }),
    );
    const out = await listRecords({ apiName: 'Customer', page: 2, pageSize: 10 });
    const { path } = lastCall();
    const url = new URL(path, 'http://x');
    expect(url.pathname).toBe('/api/v1/objects/Customer/records');
    expect(url.searchParams.get('legacy')).toBe('offset');
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('pageSize')).toBe('10');
    expect(url.searchParams.has('cursor')).toBe(false);
    expect(out).toMatchObject({ total: 42, page: 2, pageSize: 10 });
    expect(out.items.map((r) => [r.id, r.objectId, r.data])).toEqual([
      ['r1', 'obj-1', { Name: 'Ana' }],
      ['r2', 'obj-1', { Name: 'Beto' }],
    ]);
  });

  it('maps limit to pageSize when no mode is given', async () => {
    backendFetch.mockResolvedValueOnce(json({ items: [], total: 0, page: 1, pageSize: 25 }));
    await listRecords({ apiName: 'Customer', limit: 25 });
    const url = new URL(lastCall().path, 'http://x');
    expect(url.searchParams.get('legacy')).toBe('offset');
    expect(url.searchParams.get('pageSize')).toBe('25');
    expect(url.searchParams.has('limit')).toBe(false);
  });

  it('uses the cursor mode only when a cursor is given (legacy + cursor is a 400)', async () => {
    backendFetch.mockResolvedValueOnce(json({ items: [], nextCursor: null, pageSize: 20 }));
    await listRecords({ apiName: 'Customer', limit: 20, cursor: 'abc' });
    const url = new URL(lastCall().path, 'http://x');
    expect(url.searchParams.get('cursor')).toBe('abc');
    expect(url.searchParams.has('legacy')).toBe(false);
  });

  it('keeps full-text search working: Rust ignores q in the offset envelope, so q uses the cursor page', async () => {
    backendFetch.mockResolvedValueOnce(json({ items: [], nextCursor: null, pageSize: 20 }));
    await listRecords({ apiName: 'Customer', q: ' ana ' });
    const url = new URL(lastCall().path, 'http://x');
    expect(url.searchParams.get('q')).toBe('ana');
    expect(url.searchParams.has('legacy')).toBe(false);
  });

  it('an explicit legacy=offset wins over q (previous behavior)', async () => {
    backendFetch.mockResolvedValueOnce(json({ items: [], total: 0, page: 1, pageSize: 20 }));
    await listRecords({ apiName: 'Customer', q: 'ana', legacy: 'offset' });
    expect(new URL(lastCall().path, 'http://x').searchParams.get('legacy')).toBe('offset');
  });
});

describe('create / patch send strict {data} bodies', () => {
  it('POST sends exactly {data} without reserved keys', async () => {
    backendFetch.mockResolvedValueOnce(json(rec('r1', { Name: 'Ana' }), 201));
    const out = await createRecord({
      apiName: 'Customer',
      data: { Name__c: 'Ana', id: 'x', createdAt: 'y', ownerId: 'z' },
    });
    const { path, init } = lastCall();
    expect(path).toBe('/api/v1/objects/Customer/records');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body!)).toEqual({ data: { Name: 'Ana', ownerId: 'z' } });
    expect(out.id).toBe('r1');
  });

  it('PATCH sends exactly {data}', async () => {
    backendFetch.mockResolvedValueOnce(json(rec('r1', { Name: 'Bea' })));
    await patchRecord({ apiName: 'Customer', recordId: 'r1', data: { Name: 'Bea' } });
    const { path, init } = lastCall();
    expect(path).toBe('/api/v1/objects/Customer/records/r1');
    expect(init.method).toBe('PATCH');
    expect(Object.keys(JSON.parse(init.body!))).toEqual(['data']);
  });

  it('an empty patch is refused before any request', async () => {
    await expect(
      patchRecord({ apiName: 'Customer', recordId: 'r1', data: { id: 'x' } }),
    ).rejects.toMatchObject({ code: 'EMPTY_PATCH' });
    expect(backendFetch).not.toHaveBeenCalled();
  });
});

describe('Rust problem+json errors', () => {
  it('READ_ONLY_FIELD 400 becomes a Spanish message naming the fields', async () => {
    backendFetch.mockResolvedValueOnce(
      problem(400, 'READ_ONLY_FIELD', 'orderNumber is read-only', [
        { pointer: '/data/orderNumber', detail: 'orderNumber is read-only' },
        { pointer: '/data/status', detail: 'status is read-only' },
      ]),
    );
    const err = await patchRecord({
      apiName: 'Customer',
      recordId: 'r1',
      data: { status: 'x' },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomObjectError);
    expect(err).toMatchObject({
      statusCode: 400,
      code: 'READ_ONLY_FIELD',
      message: 'Los campos orderNumber, status son de solo lectura y no se pueden modificar.',
    });
  });

  it('VALIDATION_ERROR keeps one issue per pointer, with the field as path', async () => {
    backendFetch.mockResolvedValueOnce(
      problem(400, 'VALIDATION_ERROR', 'invalid', [
        { pointer: '/data/age', detail: 'age must be a number' },
        { pointer: '/data/a~1b', detail: 'bad' },
      ]),
    );
    const err = await createRecord({ apiName: 'Customer', data: { age: 'x' } }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      code: 'VALIDATION_ERROR',
      issues: [
        { path: 'age', message: 'age must be a number' },
        { path: 'a/b', message: 'bad' },
      ],
    });
  });

  it('FIELD_PERMISSION 403 reads as a Spanish message', async () => {
    backendFetch.mockResolvedValueOnce(
      problem(403, 'FIELD_PERMISSION', 'missing field capability', [
        { pointer: '/data/secret', detail: 'missing capability to edit secret' },
      ]),
    );
    const err = await createRecord({ apiName: 'Customer', data: { secret: 1 } }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      statusCode: 403,
      code: 'FIELD_PERMISSION',
      message: 'No tenés permiso para editar: secret.',
    });
  });

  it('an English detail is replaced by the copy of the code', async () => {
    backendFetch.mockResolvedValueOnce(problem(404, 'RECORD_NOT_FOUND', 'Record not found'));
    const err = await getRecord({ apiName: 'Customer', recordId: 'zz' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 404, code: 'RECORD_NOT_FOUND', message: 'No se encontró el registro solicitado.' });
  });
});

describe('FLS: unreadable fields are absent', () => {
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
          editable: false,
        },
      ],
    },
  };

  it('schema without the unreadable field loads; a record without it renders', async () => {
    backendFetch.mockResolvedValueOnce(json(schema));
    backendFetch.mockResolvedValueOnce(
      json({ items: [schema.object], total: 1, page: 1, pageSize: 100 } satisfies ObjectList),
    );
    const fields = await listFields('Customer');
    expect(lastCallPaths()[0]).toBe('/api/v1/objects/Customer/schema');
    expect(fields.map((f) => f.apiName)).toEqual(['Name']);

    backendFetch.mockResolvedValueOnce(json(rec('r1', {})));
    const record = await getRecord({ apiName: 'Customer', recordId: 'r1' });
    expect(record.data).toEqual({});
    expect(deriveRecordLabel(record)).toBe('r1');
  });

  it('a record whose data member is missing or null is normalized to {}', async () => {
    const bare = { ...rec('r9', {}), data: undefined };
    backendFetch.mockResolvedValueOnce(
      json({ items: [bare, { ...bare, id: 'r10', data: null }], total: 2, page: 1, pageSize: 20 }),
    );
    const out = await listRecords({ apiName: 'Customer' });
    expect(out.items.map((r) => r.data)).toEqual([{}, {}]);
  });

  it('lookup options fall back to the id when the label field is unreadable', async () => {
    backendFetch.mockResolvedValueOnce(
      json({ items: [rec('r1', {}), rec('r2', { Name: 'Ana' })], total: 2, page: 1, pageSize: 50 }),
    );
    expect(await getLookupOptions('Customer')).toEqual([
      { value: 'r1', label: 'r1' },
      { value: 'r2', label: 'Ana' },
    ]);
  });
});

describe('listObjects pages through the discovery list', () => {
  it('asks pageSize=100 and follows pages until total is reached', async () => {
    const obj = (n: number) => ({
      id: `o${n}`,
      apiName: `Obj${n}`,
      isSystem: false,
      label: 'x',
      pluralLabel: 'xs',
      isActive: true,
      version: 1,
      createdAt: '',
      updatedAt: '',
      permissionResource: 'x',
      owd: 'private',
    });
    backendFetch.mockResolvedValueOnce(json({ items: [obj(1), obj(2)], total: 3, page: 1, pageSize: 2 }));
    backendFetch.mockResolvedValueOnce(json({ items: [obj(3)], total: 3, page: 2, pageSize: 2 }));
    const out = await listObjects();
    expect(out.map((o) => o.apiName)).toEqual(['Obj1', 'Obj2', 'Obj3']);
    const [first, second] = lastCallPaths();
    expect(first).toBe('/api/v1/objects?pageSize=100&page=1');
    expect(second).toBe('/api/v1/objects?pageSize=100&page=2');
  });
});

function lastCallPaths(): string[] {
  return backendFetch.mock.calls.map((c) => c[1] as string);
}
