import { describe, expect, it } from 'vitest';
import { CustomObjectError } from '@/core/types/customObjects';
import {
  availableOrderActions,
  buildSqlOrderCreateBody,
  buildSqlOrderPatchBody,
  sqlOrderActionPath,
  isSqlOrderApiName,
  isSqlOrderFormOmittedField,
  sqlOrderStatusTransitionPath,
  sqlOrderToEnvelope,
  type SqlOrder,
} from '../sqlOrderHelpers';

const ORDER: SqlOrder = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  objectId: 'obj-order',
  data: {
    orderNumber: 'ORD-2026-042',
    customerId: '11111111-2222-3333-4444-555555555555',
    status: 'borrador',
    notes: 'Retira en sucursal',
  },
  ownerId: 'owner-1',
  lastModifiedBy: 'owner-1',
  createdAt: '2026-08-01T12:00:00.000Z',
  updatedAt: '2026-08-02T12:00:00.000Z',
  items: [
    { id: 'l1', productId: 'prod-a', qty: 2, unitPriceCents: 500, lineTotalCents: 1000, currency: 'ARS' },
    { id: 'l2', productId: 'prod-b', qty: 1, unitPriceCents: 250, lineTotalCents: 250, currency: 'ARS' },
  ],
  currency: 'ARS',
  totals: [{ currency: 'ARS', totalCents: 1250 }],
  totalCents: 1250,
};

describe('isSqlOrderApiName', () => {
  it('matches Order with or without __c', () => {
    expect(isSqlOrderApiName('Order')).toBe(true);
    expect(isSqlOrderApiName('order')).toBe(true);
    expect(isSqlOrderApiName('Order__c')).toBe(true);
    expect(isSqlOrderApiName('Product')).toBe(false);
  });
});

describe('isSqlOrderFormOmittedField', () => {
  it('omits Name, productId and qty from the Pedido form', () => {
    expect(isSqlOrderFormOmittedField('Name')).toBe(true);
    expect(isSqlOrderFormOmittedField('productId')).toBe(true);
    expect(isSqlOrderFormOmittedField('qty')).toBe(true);
    expect(isSqlOrderFormOmittedField('customerId')).toBe(false);
    expect(isSqlOrderFormOmittedField('notes')).toBe(false);
  });
});

describe('sqlOrderToEnvelope', () => {
  it('keeps the readable data, the lines and the total on the envelope', () => {
    const envelope = sqlOrderToEnvelope(ORDER);
    expect(envelope.id).toBe(ORDER.id);
    expect(envelope.objectId).toBe('obj-order');
    expect(envelope.data).toMatchObject({
      Name: 'ORD-2026-042',
      orderNumber: 'ORD-2026-042',
      customerId: '11111111-2222-3333-4444-555555555555',
      status: 'borrador',
      notes: 'Retira en sucursal',
      totalCents: 1250,
    });
    expect(envelope.data.items).toEqual([
      { id: 'l1', productId: 'prod-a', qty: 2, unitPriceCents: 500, lineTotalCents: 1000, currency: 'ARS' },
      { id: 'l2', productId: 'prod-b', qty: 1, unitPriceCents: 250, lineTotalCents: 250, currency: 'ARS' },
    ]);
    expect(envelope.createdBy).toBe('owner-1');
    expect(envelope.deletedAt).toBeNull();
  });

  it('does not invent fields FLS hid (no customerId in data -> none on the envelope)', () => {
    const envelope = sqlOrderToEnvelope({
      ...ORDER,
      data: { orderNumber: 'ORD-2026-042', status: 'borrador' },
    });
    expect('customerId' in envelope.data).toBe(false);
  });
});

describe('buildSqlOrderCreateBody', () => {
  const customerId = 'f0139f64-9e9d-425a-8182-393220696203';
  const productId = '22222222-2222-4222-8222-222222222201';
  const productIdB = '22222222-2222-4222-8222-222222222202';

  it('builds {data, items}; status and orderNumber are never sent', () => {
    expect(
      buildSqlOrderCreateBody({
        customerId,
        items: JSON.stringify([
          { productId, qty: 2 },
          { productId: productIdB, qty: 1 },
        ]),
        notes: 'Retira en sucursal',
        status: 'confirmado',
        orderNumber: 'ORD-1',
      }),
    ).toEqual({
      data: { customerId, notes: 'Retira en sucursal' },
      items: [
        { productId, qty: 2 },
        { productId: productIdB, qty: 1 },
      ],
    });
  });

  it('still accepts legacy single productId + qty', () => {
    expect(buildSqlOrderCreateBody({ customerId, productId, qty: 2 })).toEqual({
      data: { customerId },
      items: [{ productId, qty: 2 }],
    });
  });

  it('defaults qty to 1 when omitted', () => {
    expect(buildSqlOrderCreateBody({ customerId, productId })).toEqual({
      data: { customerId },
      items: [{ productId, qty: 1 }],
    });
  });

  it('requires the customer (Spanish message) and at least one product', () => {
    expect(() => buildSqlOrderCreateBody({ productId })).toThrow('El pedido necesita un cliente.');
    expect(() => buildSqlOrderCreateBody({ customerId })).toThrow(CustomObjectError);
    expect(() => buildSqlOrderCreateBody({ customerId, items: [] })).toThrow(CustomObjectError);
  });

  it('refuses more than 200 lines before calling the backend', () => {
    const items = Array.from({ length: 201 }, () => ({ productId, qty: 1 }));
    expect(() => buildSqlOrderCreateBody({ customerId, items })).toThrow(
      'Un pedido admite hasta 200 productos.',
    );
  });
});

describe('buildSqlOrderPatchBody', () => {
  const customerId = 'f0139f64-9e9d-425a-8182-393220696203';

  it('keeps only customerId and notes', () => {
    expect(
      buildSqlOrderPatchBody({
        customerId,
        notes: 'x',
        status: 'enviado',
        orderNumber: 'ORD-1',
        items: [],
        Name: 'n',
      }),
    ).toEqual({ data: { customerId, notes: 'x' } });
  });

  it('is EMPTY_PATCH when nothing editable is left', () => {
    expect(() => buildSqlOrderPatchBody({ status: 'x', items: [] })).toThrow(CustomObjectError);
  });

  it('keeps null notes (clear) and rejects a non-UUID customer', () => {
    expect(buildSqlOrderPatchBody({ notes: null })).toEqual({ data: { notes: null } });
    expect(() => buildSqlOrderPatchBody({ customerId: 'nope' })).toThrow(CustomObjectError);
  });
});

describe('sqlOrderStatusTransitionPath', () => {
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const base = `/objects/Order/records/${id}/actions`;

  it('maps every target status onto the Rust action path', () => {
    expect(sqlOrderStatusTransitionPath(id, 'confirmado')).toBe(`${base}/confirm`);
    expect(sqlOrderStatusTransitionPath(id, 'enviado')).toBe(`${base}/ship`);
    expect(sqlOrderStatusTransitionPath(id, 'entregado')).toBe(`${base}/deliver`);
    expect(sqlOrderStatusTransitionPath(id, 'cancelado')).toBe(`${base}/cancel`);
    expect(sqlOrderStatusTransitionPath(id, 'borrador')).toBe(`${base}/rollback`);
  });

  it('encodes the id', () => {
    expect(sqlOrderActionPath('a/b?c', 'confirm')).toBe(
      '/objects/Order/records/a%2Fb%3Fc/actions/confirm',
    );
  });

  it('rejects unknown statuses', () => {
    expect(() => sqlOrderStatusTransitionPath(id, 'unknown')).toThrow(CustomObjectError);
  });
});

describe('availableOrderActions (status x grants, fail-closed)', () => {
  const edit = ['orders:edit'];
  const all = ['orders:edit', 'orders:modify_all'];

  it('shows the actions of each status', () => {
    expect(availableOrderActions('borrador', edit)).toEqual(['confirm', 'cancel']);
    expect(availableOrderActions('confirmado', all)).toEqual(['ship', 'cancel', 'rollback']);
    expect(availableOrderActions('enviado', edit)).toEqual(['deliver']);
    expect(availableOrderActions('entregado', all)).toEqual([]);
    expect(availableOrderActions('cancelado', all)).toEqual([]);
  });

  it('hides rollback without modify_all', () => {
    expect(availableOrderActions('confirmado', edit)).toEqual(['ship', 'cancel']);
  });

  it('shows nothing without orders:edit, even with modify_all alone', () => {
    expect(availableOrderActions('borrador', ['orders:read'])).toEqual([]);
    expect(availableOrderActions('confirmado', ['orders:modify_all'])).toEqual([]);
    expect(availableOrderActions('borrador', [])).toEqual([]);
    expect(availableOrderActions('borrador', undefined)).toEqual([]);
    expect(availableOrderActions('borrador', null)).toEqual([]);
  });

  it('shows nothing for an unknown or missing status', () => {
    expect(availableOrderActions('weird', all)).toEqual([]);
    expect(availableOrderActions(undefined, all)).toEqual([]);
  });
});

describe('the standard fields of an order (sellium-records S16)', () => {
  const customerId = 'f0139f64-9e9d-425a-8182-393220696203';
  const productId = '22222222-2222-4222-8222-222222222201';
  const written = {
    deliveryMethod: 'Envío',
    deliveryDate: '2027-01-15',
    paymentStatus: 'Pendiente',
    origin: 'Mostrador',
  };

  it('travel on create, leaving out what was not filled', () => {
    const data = { customerId, productId, ...written, deliveryAddress: '', paymentMethod: null };
    expect(buildSqlOrderCreateBody(data).data).toEqual({ customerId, ...written });
  });

  it('travel on edit, an emptied one as null; server-owned members never do', () => {
    const data = { ...written, paymentMethod: '', status: 'x', orderNumber: 'x', totalCents: 1 };
    expect(buildSqlOrderPatchBody(data).data).toEqual({ ...written, paymentMethod: null });
  });

  // The platform's own is never in a form; a tenant may have one of its own.
  it('include a `cancelReason` the tenant made', () => {
    const data = { customerId, productId, cancelReason: 'mía' };
    expect(buildSqlOrderCreateBody(data).data).toEqual({ customerId, cancelReason: 'mía' });
    expect(buildSqlOrderPatchBody({ cancelReason: 'mía' }).data).toEqual({ cancelReason: 'mía' });
  });
});
