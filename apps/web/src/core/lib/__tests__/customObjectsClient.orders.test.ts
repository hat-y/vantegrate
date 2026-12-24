// @vitest-environment node
//
// Black-box tests of the Order branches of customObjectsClient against the Rust records API
// (T57): create sends {data, items}, GET answers items, PATCH sends only editable fields, status
// changes hit the exact action path, and problem+json codes survive. The real backServerFetch
// runs; only backendFetch (network edge) and the session cookie are faked, with typeshare-shaped
// payloads (OrderDto, RecordDto, Problem).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderDto, Problem } from '@vantegrate/api-types';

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

const { listRecords, getRecord, createRecord, patchRecord } = await import(
  '@/core/lib/customObjectsClient'
);
const { CustomObjectError } = await import('@/core/types/customObjects');

const ID = '0192f0aa-0000-7000-8000-000000000001';
const CUSTOMER = '0192f0aa-0000-7000-8000-0000000000c1';
const PRODUCT = '0192f0aa-0000-7000-8000-0000000000a1';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
function problem(status: number, code: string, detail: string): Response {
  const body: Problem = {
    type: 'about:blank',
    title: 'Error',
    status,
    detail,
    instance: '/x',
    traceId: 't',
    errors: [],
    code,
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  });
}
function order(status = 'borrador', extra: Record<string, unknown> = {}): OrderDto {
  return {
    id: ID,
    objectId: 'obj-order',
    data: { orderNumber: 'ORD-2026-001', customerId: CUSTOMER, status, ...extra },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ownerId: 'u1',
    items: [
      { id: 'l1', productId: PRODUCT, qty: 2, unitPriceCents: 500, lineTotalCents: 1000, currency: 'ARS' },
    ],
    currency: 'ARS',
    totals: [{ currency: 'ARS', totalCents: 1000 }],
    totalCents: 1000,
  };
}
const call = (n = 0) => {
  const [, path, init] = backendFetch.mock.calls[n] as [unknown, string, RequestInit];
  return { path, method: init.method, body: init.body };
};

beforeEach(() => {
  backendFetch.mockReset();
});

describe('Order records on Rust', () => {
  it('createRecord POSTs /objects/Order/records with {data, items} and returns the lines', async () => {
    backendFetch.mockResolvedValue(json(order(), 201));
    const created = await createRecord({
      apiName: 'Order',
      data: {
        customerId: CUSTOMER,
        notes: 'n',
        status: 'confirmado',
        items: JSON.stringify([{ productId: PRODUCT, qty: 2 }]),
      },
    });
    expect(call()).toEqual({
      path: '/api/v1/objects/Order/records',
      method: 'POST',
      body: JSON.stringify({
        data: { customerId: CUSTOMER, notes: 'n' },
        items: [{ productId: PRODUCT, qty: 2 }],
      }),
    });
    expect(created.id).toBe(ID);
    expect(created.data.orderNumber).toBe('ORD-2026-001');
    expect(created.data.items).toEqual([
      { id: 'l1', productId: PRODUCT, qty: 2, unitPriceCents: 500, lineTotalCents: 1000, currency: 'ARS' },
    ]);
  });

  it('createRecord without a customer fails before any request, in Spanish', async () => {
    await expect(
      createRecord({ apiName: 'Order', data: { items: [{ productId: PRODUCT, qty: 1 }] } }),
    ).rejects.toMatchObject({ code: 'VALIDATION', message: 'El pedido necesita un cliente.' });
    expect(backendFetch).not.toHaveBeenCalled();
  });

  it('getRecord GETs the record with its items and total', async () => {
    backendFetch.mockResolvedValue(json(order()));
    const rec = await getRecord({ apiName: 'Order', recordId: ID });
    expect(call()).toMatchObject({ path: `/api/v1/objects/Order/records/${ID}` });
    expect(rec.data.totalCents).toBe(1000);
    expect((rec.data.items as unknown[]).length).toBe(1);
  });

  it('an order is named by its number, also when it stores a Name; without one, by its Name', async () => {
    backendFetch.mockResolvedValue(
      json({
        items: [order('borrador', { Name: 'Pedido 5' }), { ...order(), data: { Name: 'Pedido 6' } }],
        total: 2,
        page: 1,
        pageSize: 20,
      }),
    );
    const listed = await listRecords({ apiName: 'Order' });
    expect(listed.items.map((r) => r.data.Name)).toEqual(['ORD-2026-001', 'Pedido 6']);
    backendFetch.mockResolvedValue(json({ ...order(), data: { Name: 'Pedido 6', status: 'borrador' } }));
    expect((await getRecord({ apiName: 'Order', recordId: ID })).data.Name).toBe('Pedido 6');
    backendFetch.mockResolvedValue(json(order('borrador', { Name: 'Pedido 5' })));
    expect((await getRecord({ apiName: 'Order', recordId: ID })).data.Name).toBe('ORD-2026-001');
  });

  it('patchRecord sends only customerId/notes as {data} via PATCH', async () => {
    backendFetch.mockResolvedValue(json(order('borrador', { notes: 'nuevo' })));
    await patchRecord({
      apiName: 'Order',
      recordId: ID,
      data: { notes: 'nuevo', orderNumber: 'ORD-9', items: [] },
    });
    expect(call()).toEqual({
      path: `/api/v1/objects/Order/records/${ID}`,
      method: 'PATCH',
      body: JSON.stringify({ data: { notes: 'nuevo' } }),
    });
  });

  it('patchRecord with only non-editable members is EMPTY_PATCH and sends nothing', async () => {
    await expect(
      patchRecord({ apiName: 'Order', recordId: ID, data: { orderNumber: 'x' } }),
    ).rejects.toMatchObject({ code: 'EMPTY_PATCH' });
    expect(backendFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['confirmado', 'confirm'],
    ['enviado', 'ship'],
    ['entregado', 'deliver'],
    ['cancelado', 'cancel'],
    ['borrador', 'rollback'],
  ])('patchRecord status=%s POSTs the %s action with no body', async (status, action) => {
    backendFetch.mockResolvedValue(json(order(status)));
    const rec = await patchRecord({ apiName: 'Order', recordId: ID, data: { status } });
    expect(call()).toEqual({
      path: `/api/v1/objects/Order/records/${ID}/actions/${action}`,
      method: 'POST',
      body: undefined,
    });
    expect(rec.data.status).toBe(status);
  });

  it('a status change mixed with other fields is refused without a request', async () => {
    await expect(
      patchRecord({ apiName: 'Order', recordId: ID, data: { status: 'enviado', notes: 'x' } }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(backendFetch).not.toHaveBeenCalled();
  });

  it('keeps the problem code of STOCK_INSUFFICIENT and INVALID_STATE_TRANSITION (409)', async () => {
    backendFetch.mockResolvedValueOnce(problem(409, 'STOCK_INSUFFICIENT', 'short'));
    await expect(
      patchRecord({ apiName: 'Order', recordId: ID, data: { status: 'confirmado' } }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'STOCK_INSUFFICIENT' });
    backendFetch.mockResolvedValueOnce(problem(409, 'INVALID_STATE_TRANSITION', 'no'));
    const err = await patchRecord({
      apiName: 'Order',
      recordId: ID,
      data: { status: 'enviado' },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomObjectError);
    expect(err).toMatchObject({ statusCode: 409, code: 'INVALID_STATE_TRANSITION' });
  });

  it('a backend READ_ONLY_FIELD problem keeps its code', async () => {
    backendFetch.mockResolvedValue(problem(422, 'READ_ONLY_FIELD', 'status is read-only'));
    await expect(
      patchRecord({ apiName: 'Order', recordId: ID, data: { notes: 'x' } }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_FIELD' });
  });

  it('listRecords(Order) uses the generic records route and shows orderNumber as Name', async () => {
    backendFetch.mockResolvedValue(
      json({
        items: [
          {
            id: ID,
            objectId: 'obj-order',
            data: { orderNumber: 'ORD-2026-001', status: 'borrador' },
            createdAt: '',
            updatedAt: '',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      }),
    );
    const list = await listRecords({ apiName: 'Order' });
    expect(call().path).toMatch(/^\/api\/v1\/objects\/Order\/records\?/);
    expect(call().path).not.toContain('/orders');
    expect(list.items[0].data.Name).toBe('ORD-2026-001');
  });

  it('related lists filter on the generic Order route by customer and by product (D64)', async () => {
    const { listSqlOrders } = await import('@/core/lib/registry/sqlOrders');
    backendFetch.mockImplementation(async () => json({ items: [], total: 0, page: 1, pageSize: 20 }));
    await listSqlOrders({ page: 1, pageSize: 20, legacy: 'offset', customerId: CUSTOMER });
    expect(decodeURIComponent(call().path)).toContain(`filter[customerId]=${CUSTOMER}`);
    expect(call().path).toMatch(/^\/api\/v1\/objects\/Order\/records\?/);
    backendFetch.mockClear();
    await listSqlOrders({ page: 1, pageSize: 20, legacy: 'offset', productId: PRODUCT });
    expect(decodeURIComponent(call().path)).toContain(`productId=${PRODUCT}`);
    expect(call().path).toMatch(/^\/api\/v1\/objects\/Order\/records\?/);
  });

  it('add-item and remove-item send {productId, qty} / {itemId} to their action paths', async () => {
    const { addSqlOrderItem, removeSqlOrderItem } = await import('@/core/lib/registry/sqlOrders');
    backendFetch.mockImplementation(async () => json(order()));
    await addSqlOrderItem(ID, { productId: PRODUCT, qty: 3 });
    await removeSqlOrderItem(ID, 'l1');
    expect(call(0)).toEqual({
      path: `/api/v1/objects/Order/records/${ID}/actions/add-item`,
      method: 'POST',
      body: JSON.stringify({ productId: PRODUCT, qty: 3 }),
    });
    expect(call(1)).toEqual({
      path: `/api/v1/objects/Order/records/${ID}/actions/remove-item`,
      method: 'POST',
      body: JSON.stringify({ itemId: 'l1' }),
    });
  });
});
