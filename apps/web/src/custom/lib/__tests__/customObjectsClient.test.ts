// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CustomObjectError } from '@/custom/types/customObjects';
import { listObjects, listFields, listRecords, getRecord, createRecord, patchRecord, getLookupOptions, deriveRecordLabel } from '@/custom/lib/customObjectsClient';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeObjectDefinition(overrides: Partial<Record<string, unknown>> = {}) {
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

function makeFieldDefinition(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'Name',
    label: 'Name',
    kind: 'text',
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

// ---------------------------------------------------------------------------
// Mock backServerFetch
// ---------------------------------------------------------------------------

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: vi.fn(),
}));

import { backServerFetch } from '@/core/lib/backServerFetch';

describe('listObjects', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns well-formed ObjectDefinition[] when backend returns valid payload', async () => {
    const fixture = [makeObjectDefinition(), makeObjectDefinition({ id: 'obj-2', apiName: 'Order' })];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    const result = await listObjects();
    expect(result).toEqual(fixture);
  });

  it('returns ObjectDefinition[] from a wrapped payload', async () => {
    const fixture = [makeObjectDefinition()];
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: fixture,
      total: 1,
      page: 1,
      pageSize: 20,
    });

    await expect(listObjects()).resolves.toEqual(fixture);
  });

  it('returns ObjectDefinition[] from a legacy flat payload', async () => {
    const fixture = [makeObjectDefinition()];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listObjects()).resolves.toEqual(fixture);
  });

  it('throws SCHEMA_VALIDATION when backend returns neither supported shape', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({ items: 'invalid' });

    await expect(listObjects()).rejects.toMatchObject({
      statusCode: 502,
      code: 'SCHEMA_VALIDATION',
      message: 'listObjects: expected an array or {items: array}',
    });
  });

  it('throws SCHEMA_VALIDATION when an entry is missing apiName', async () => {
    const fixture = [makeObjectDefinition(), { id: 'obj-2' }]; // no apiName
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listObjects()).rejects.toThrow(CustomObjectError);
    await expect(listObjects()).rejects.toMatchObject({
      code: 'SCHEMA_VALIDATION',
    });
  });
});

describe('Order SQL runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('listRecords(Order) hits /orders instead of CO records', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [
        {
          id: 'ord-1',
          orderNumber: 'ORD-2026-001',
          customerId: 'cus-1',
          status: 'borrador',
          notes: null,
          ownerId: 'u-1',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
          items: [{ productId: 'prod-1', qty: 2 }],
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const result = await listRecords({
      apiName: 'Order',
      legacy: 'offset',
      page: 1,
      pageSize: 20,
      filter: { customerId: 'cus-1' },
    });

    expect(backServerFetch).toHaveBeenCalledWith(
      expect.stringMatching(/^\/orders\?/),
    );
    const called = String(vi.mocked(backServerFetch).mock.calls[0]?.[0]);
    // PR-orders-parity: customerId is now forwarded as `filter[customerId]=…`
    // (the unified filter shape) instead of the legacy `customerId=…` form.
    expect(called).toContain('filter%5BcustomerId%5D=cus-1');
    expect(result).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(result.items[0]).toMatchObject({
      id: 'ord-1',
      data: {
        customerId: 'cus-1',
        status: 'borrador',
        items: [{ productId: 'prod-1', qty: 2 }],
      },
    });
  });

  it('getRecord(Order) hits /orders/:id', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      id: 'ord-2',
      orderNumber: 'ORD-2026-002',
      customerId: 'cus-2',
      status: 'confirmado',
      notes: 'ok',
      ownerId: 'u-1',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      items: [],
    });

    const record = await getRecord({ apiName: 'Order', recordId: 'ord-2' });
    expect(backServerFetch).toHaveBeenCalledWith('/orders/ord-2');
    expect(record.id).toBe('ord-2');
    expect(record.data.status).toBe('confirmado');
  });

  it('createRecord(Order) POSTs /orders with items, not Order CO', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      id: 'ord-3',
      orderNumber: 'ORD-2026-003',
      customerId: 'f0139f64-9e9d-425a-8182-393220696203',
      status: 'borrador',
      notes: null,
      ownerId: 'u-1',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      items: [{ productId: '22222222-2222-4222-8222-222222222201', qty: 1 }],
    });

    const created = await createRecord({
      apiName: 'Order',
      data: {
        customerId: 'f0139f64-9e9d-425a-8182-393220696203',
        productId: '22222222-2222-4222-8222-222222222201',
        qty: 1,
      },
    });

    expect(backServerFetch).toHaveBeenCalledWith(
      '/orders',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          customerId: 'f0139f64-9e9d-425a-8182-393220696203',
          items: [
            {
              productId: '22222222-2222-4222-8222-222222222201',
              qty: 1,
            },
          ],
        }),
      }),
    );
    expect(created.id).toBe('ord-3');
    expect(created.data).toMatchObject({
      customerId: 'f0139f64-9e9d-425a-8182-393220696203',
      status: 'borrador',
      items: [
        { productId: '22222222-2222-4222-8222-222222222201', qty: 1 },
      ],
    });
  });

  it('patchRecord(Order) status POSTs /orders/:id/confirm, not CO PATCH', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      id: 'ord-4',
      orderNumber: 'ORD-2026-004',
      customerId: 'cus-4',
      status: 'confirmado',
      notes: null,
      ownerId: 'u-1',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      items: [{ productId: 'prod-1', qty: 1 }],
    });

    const updated = await patchRecord({
      apiName: 'Order',
      recordId: 'ord-4',
      data: { status: 'confirmado' },
    });

    expect(backServerFetch).toHaveBeenCalledWith(
      '/orders/ord-4/confirm',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(updated.data.status).toBe('confirmado');
  });

  // ─── PR-orders-parity: rich query forwarding ───────────────────────────
  // Symmetric with the CO endpoint: sort, cursor, limit, q, total, and
  // filter[...] must reach the SQL backend. The previous implementation
  // silently dropped everything except customerId/productId/status.

  it('listRecords(Order, { sort }) threads sort=-createdAt into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      pageSize: 20,
    });

    await listRecords({
      apiName: 'Order',
      sort: ['-createdAt'],
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toContain('sort=-createdAt');
    expect(String(path)).not.toContain('legacy=offset');
  });

  it('listRecords(Order, { q }) threads q=martillo into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      pageSize: 20,
    });

    await listRecords({
      apiName: 'Order',
      q: 'martillo',
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toContain('q=martillo');
  });

  it('listRecords(Order, { limit }) threads limit=5 into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      pageSize: 5,
    });

    await listRecords({
      apiName: 'Order',
      limit: 5,
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toContain('limit=5');
    expect(String(path)).not.toContain('page=');
    expect(String(path)).not.toContain('pageSize=');
  });

  it('listRecords(Order, { cursor }) threads cursor=... into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      nextCursor: 'eyJ2Ijox',
      pageSize: 20,
    });

    await listRecords({
      apiName: 'Order',
      cursor: 'eyJ2Ijox',
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toContain('cursor=eyJ2Ijox');
  });

  it('listRecords(Order, { total: true }) threads total=true into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      pageSize: 20,
      total: 42,
    });

    await listRecords({
      apiName: 'Order',
      total: true,
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toContain('total=true');
  });

  it('listRecords(Order, { filter }) threads filter[customerId__in]=... into the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });

    await listRecords({
      apiName: 'Order',
      legacy: 'offset',
      filter: { customerId__in: 'cus-1,cus-2' },
    });

    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    // `__in` operator suffix is preserved (mirrors the CO URL contract).
    expect(String(path)).toContain('filter%5BcustomerId__in%5D=cus-1%2Ccus-2');
  });

  it('listRecords(Order) cursor-mode response carries nextCursor through', async () => {
    // `sqlOrderToEnvelope` rewrites the row into a RecordEnvelope (id,
    // objectId, data, createdBy, lastModifiedBy, ...). The test pins the
    // discriminator keys rather than the exact transformed body to keep the
    // assertion stable across helper refactors.
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [
        {
          id: 'ord-1',
          orderNumber: 'ORD-2026-001',
          customerId: 'cus-1',
          status: 'borrador',
          notes: null,
          ownerId: 'u-1',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
          items: [{ productId: 'prod-1', qty: 2 }],
        },
      ],
      nextCursor: 'eyJ2Ijox',
      pageSize: 20,
    });

    const result = await listRecords({
      apiName: 'Order',
      limit: 20,
    });

    expect('nextCursor' in result).toBe(true);
    expect('page' in result).toBe(false);
    expect((result as { nextCursor: string | null }).nextCursor).toBe('eyJ2Ijox');
    expect(result.items[0]?.id).toBe('ord-1');
    expect(result.items[0]?.data.status).toBe('borrador');
  });

  it('listRecords(Order) legacy-mode response carries page/pageSize/total', async () => {
    const offsetEnv = {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    };
    vi.mocked(backServerFetch).mockResolvedValueOnce(offsetEnv);

    const result = await listRecords({
      apiName: 'Order',
      legacy: 'offset',
    });

    expect(result).toEqual(offsetEnv);
    expect('page' in result).toBe(true);
    expect('nextCursor' in result).toBe(false);
  });
});

describe('listFields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns well-formed FieldDefinition[] when backend returns valid payload', async () => {
    const fixture = [
      makeFieldDefinition(),
      makeFieldDefinition({ id: 'f-2', apiName: 'Status', kind: 'picklist' }),
    ];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    const result = await listFields('Order');
    expect(result).toEqual(fixture);
  });

  it('returns FieldDefinition[] from a wrapped schema payload', async () => {
    const fixture = [makeFieldDefinition()];
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      object: makeObjectDefinition(),
      fields: { items: fixture, total: 1 },
    });

    await expect(listFields('Customer')).resolves.toEqual(fixture);
  });

  it('returns FieldDefinition[] from a legacy flat payload', async () => {
    const fixture = [makeFieldDefinition()];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listFields('Customer')).resolves.toEqual(fixture);
  });

  it('accepts array field definitions from the backend schema', async () => {
    const fixture = [makeFieldDefinition({ apiName: 'imageKeys', kind: 'array' })];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listFields('Product')).resolves.toEqual(fixture);
  });

  it('throws SCHEMA_VALIDATION when backend returns neither supported shape', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({ fields: [] });

    await expect(listFields('Customer')).rejects.toMatchObject({
      statusCode: 502,
      code: 'SCHEMA_VALIDATION',
      message: 'listFields(Customer): expected an array or {fields: {items: array}}',
    });
  });

  it('throws SCHEMA_VALIDATION when an entry is missing kind', async () => {
    const fixture = [makeFieldDefinition(), { id: 'f-2', apiName: 'Status' }]; // no kind
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listFields('Order')).rejects.toThrow(CustomObjectError);
    await expect(listFields('Order')).rejects.toMatchObject({
      code: 'SCHEMA_VALIDATION',
    });
  });

  it('throws SCHEMA_VALIDATION when an entry has invalid kind', async () => {
    const fixture = [
      makeFieldDefinition(),
      makeFieldDefinition({ id: 'f-2', apiName: 'Status', kind: 'invalid' }),
    ];
    vi.mocked(backServerFetch).mockResolvedValueOnce(fixture);

    await expect(listFields('Order')).rejects.toThrow(CustomObjectError);
    await expect(listFields('Order')).rejects.toMatchObject({
      code: 'SCHEMA_VALIDATION',
    });
  });
});

// ---------------------------------------------------------------------------
// getLookupOptions — slice 3 of feat/entity-form-prod-readiness.
//
// Server-side hydration for the LookupField widget. Wraps listRecords and
// maps each record to {value, label}. Returns [] on any backend error so a
// missing list never breaks the form render.
// ---------------------------------------------------------------------------

describe('getLookupOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeRecordEnvelope(
    id: string,
    data: Record<string, unknown> = {},
  ) {
    return {
      id,
      objectId: 'obj-1',
      data,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: null,
      createdBy: 'user-1',
      lastModifiedBy: 'user-1',
    };
  }

  it('returns an array of {value, label} pairs from the backend list', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [
        makeRecordEnvelope('rec-1', { name: 'Alice' }),
        makeRecordEnvelope('rec-2', { name: 'Bob' }),
      ],
      total: 2,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result).toEqual([
      { value: 'rec-1', label: 'Alice' },
      { value: 'rec-2', label: 'Bob' },
    ]);
  });

  it('passes the target apiName through to the list endpoint', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
    });

    await getLookupOptions('Customer');

    expect(backServerFetch).toHaveBeenCalledTimes(1);
    const [path] = vi.mocked(backServerFetch).mock.calls[0];
    expect(path).toBe('/objects/Customer/records?page=1&pageSize=50&legacy=offset&sort=-createdAt');
  });

  it('honours a custom limit and threads it as pageSize', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
    });

    await getLookupOptions('Customer', 10);

    const [path] = vi.mocked(backServerFetch).mock.calls[0];
    expect(path).toBe('/objects/Customer/records?page=1&pageSize=10&legacy=offset&sort=-createdAt');
  });

  it('returns [] when the backend fetch rejects (does not throw)', async () => {
    vi.mocked(backServerFetch).mockRejectedValueOnce(new Error('Backend down'));

    const result = await getLookupOptions('Customer');
    expect(result).toEqual([]);
  });

  it('returns [] when the backend returns a malformed payload', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({ items: 'not-an-array' });

    const result = await getLookupOptions('Customer');
    expect(result).toEqual([]);
  });

  it('prefers the name field for label derivation', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [makeRecordEnvelope('rec-1', { name: 'Alice' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result[0]?.label).toBe('Alice');
  });

  it('falls back to label / title / displayName / nombre / titulo in turn', async () => {
    const cases: Array<{ field: string; value: string; expected: string }> = [
      { field: 'label', value: 'L-Alice', expected: 'L-Alice' },
      { field: 'title', value: 'T-Alice', expected: 'T-Alice' },
      { field: 'displayName', value: 'D-Alice', expected: 'D-Alice' },
      { field: 'nombre', value: 'N-Alice', expected: 'N-Alice' },
      { field: 'titulo', value: 'T2-Alice', expected: 'T2-Alice' },
    ];

    for (const c of cases) {
      vi.mocked(backServerFetch).mockResolvedValueOnce({
        items: [makeRecordEnvelope('rec-1', { [c.field]: c.value })],
        total: 1,
        page: 1,
        pageSize: 50,
      });

      const result = await getLookupOptions('Customer');
      expect(result[0]?.label).toBe(c.expected);
    }
  });

  it('prefers name over label when both are present', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [makeRecordEnvelope('rec-1', { name: 'Alice', label: 'Wrong' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result[0]?.label).toBe('Alice');
  });

  it('matches label keys case-insensitively', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [makeRecordEnvelope('rec-1', { Name: 'Alice' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result[0]?.label).toBe('Alice');
  });

  it('falls back to the record id when no label-like field is found', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [makeRecordEnvelope('rec-orphan', { foo: 'bar' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result[0]?.label).toBe('rec-orphan');
  });

  it('falls back to the record id when label-like fields are empty strings', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({
      items: [makeRecordEnvelope('rec-1', { name: '', title: '   ' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });

    const result = await getLookupOptions('Customer');
    expect(result[0]?.label).toBe('rec-1');
  });
});

// ---------------------------------------------------------------------------
// deriveRecordLabel — pure helper. Tested directly to keep the precedence
// table fully covered even if getLookupOptions is refactored.
// ---------------------------------------------------------------------------

describe('deriveRecordLabel', () => {
  function makeRecord(data: Record<string, unknown> = {}, id = 'rec-1') {
    return {
      id,
      objectId: 'obj-1',
      data,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: null,
      createdBy: 'user-1',
      lastModifiedBy: 'user-1',
    };
  }

  it('returns the name field when present', () => {
    expect(deriveRecordLabel(makeRecord({ name: 'Alice' }))).toBe('Alice');
  });

  it('falls back to label when name is missing', () => {
    expect(deriveRecordLabel(makeRecord({ label: 'L-Alice' }))).toBe('L-Alice');
  });

  it('falls back to title when name and label are missing', () => {
    expect(deriveRecordLabel(makeRecord({ title: 'T-Alice' }))).toBe('T-Alice');
  });

  it('falls back to displayName when earlier keys are missing', () => {
    expect(deriveRecordLabel(makeRecord({ displayName: 'D-Alice' }))).toBe('D-Alice');
  });

  it('falls back to nombre when earlier keys are missing', () => {
    expect(deriveRecordLabel(makeRecord({ nombre: 'N-Alice' }))).toBe('N-Alice');
  });

  it('falls back to titulo when earlier keys are missing', () => {
    expect(deriveRecordLabel(makeRecord({ titulo: 'T2-Alice' }))).toBe('T2-Alice');
  });

  it('returns the record id when no label-like field is found', () => {
    expect(deriveRecordLabel(makeRecord({ foo: 'bar' }, 'rec-orphan'))).toBe('rec-orphan');
  });

  it('returns the record id when all label-like fields are empty or whitespace', () => {
    expect(deriveRecordLabel(makeRecord({ name: '', title: '   ' }))).toBe('rec-1');
  });

  it('ignores non-string label values', () => {
    expect(deriveRecordLabel(makeRecord({ name: 42 }))).toBe('rec-1');
  });

  it('prefers name over label when both are present', () => {
    expect(deriveRecordLabel(makeRecord({ name: 'Alice', label: 'Wrong' }))).toBe('Alice');
  });

  it('matches label keys case-insensitively', () => {
    expect(deriveRecordLabel(makeRecord({ Name: 'Alice' }))).toBe('Alice');
  });
});
