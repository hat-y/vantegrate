import { describe, expect, it } from 'vitest';
import { CustomObjectError } from '@/custom/types/customObjects';
import {
  buildSqlOrderCreateBody,
  isSqlOrderApiName,
  isSqlOrderFormOmittedField,
  sqlOrderStatusTransitionPath,
  sqlOrderToEnvelope,
  type SqlOrder,
} from '../sqlOrderHelpers';

const ORDER: SqlOrder = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  orderNumber: 'ORD-2026-042',
  customerId: '11111111-2222-3333-4444-555555555555',
  status: 'borrador',
  notes: 'Retira en sucursal',
  ownerId: 'owner-1',
  createdAt: '2026-08-01T12:00:00.000Z',
  updatedAt: '2026-08-02T12:00:00.000Z',
  items: [
    { productId: 'prod-a', qty: 2 },
    { productId: 'prod-b', qty: 1 },
  ],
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
  it('keeps all order_items on the envelope (M2M)', () => {
    const envelope = sqlOrderToEnvelope(ORDER);
    expect(envelope.id).toBe(ORDER.id);
    expect(envelope.objectId).toBe('sql:orders');
    expect(envelope.data).toMatchObject({
      // The primary list-column key now mirrors the readable orderNumber
      // (recordDisplayLabel prefers `Name` first). The UUID-based
      // `Pedido aaaaaaaa` placeholder no longer reaches the UI.
      Name: ORDER.orderNumber,
      orderNumber: ORDER.orderNumber,
      customerId: ORDER.customerId,
      status: 'borrador',
      notes: 'Retira en sucursal',
    });
    expect(envelope.data.productId).toBeUndefined();
    expect(envelope.data.qty).toBeUndefined();
    expect(envelope.data.items).toEqual([
      { productId: 'prod-a', qty: 2 },
      { productId: 'prod-b', qty: 1 },
    ]);
  });

  it('scopes qty/productId when filtering by product (Producto → Pedidos)', () => {
    const envelope = sqlOrderToEnvelope(ORDER, { productId: 'prod-b' });
    expect(envelope.data.productId).toBe('prod-b');
    expect(envelope.data.qty).toBe(1);
    expect(envelope.data.items).toHaveLength(2);
  });
});

describe('buildSqlOrderCreateBody', () => {
  const customerId = 'f0139f64-9e9d-425a-8182-393220696203';
  const productId = '22222222-2222-4222-8222-222222222201';
  const productIdB = '22222222-2222-4222-8222-222222222202';

  it('maps multi-item JSON onto SQL POST /orders', () => {
    expect(
      buildSqlOrderCreateBody({
        customerId,
        items: JSON.stringify([
          { productId, qty: 2 },
          { productId: productIdB, qty: 1 },
        ]),
        notes: 'Retira en sucursal',
        status: 'confirmado',
      }),
    ).toEqual({
      customerId,
      notes: 'Retira en sucursal',
      items: [
        { productId, qty: 2 },
        { productId: productIdB, qty: 1 },
      ],
    });
  });

  it('still accepts legacy single productId + qty', () => {
    expect(
      buildSqlOrderCreateBody({
        customerId,
        productId,
        qty: 2,
        notes: 'Retira en sucursal',
      }),
    ).toEqual({
      customerId,
      notes: 'Retira en sucursal',
      items: [{ productId, qty: 2 }],
    });
  });

  it('defaults qty to 1 when omitted', () => {
    expect(buildSqlOrderCreateBody({ customerId, productId })).toEqual({
      customerId,
      items: [{ productId, qty: 1 }],
    });
  });

  it('rejects missing customer or product', () => {
    expect(() => buildSqlOrderCreateBody({ productId })).toThrow(CustomObjectError);
    expect(() => buildSqlOrderCreateBody({ customerId })).toThrow(CustomObjectError);
  });
});

describe('sqlOrderStatusTransitionPath', () => {
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  it('maps StatusPath targets onto SQL transition POSTs', () => {
    expect(sqlOrderStatusTransitionPath(id, 'confirmado')).toBe(
      `/orders/${id}/confirm`,
    );
    expect(sqlOrderStatusTransitionPath(id, 'enviado')).toBe(`/orders/${id}/ship`);
    expect(sqlOrderStatusTransitionPath(id, 'entregado')).toBe(
      `/orders/${id}/deliver`,
    );
    expect(sqlOrderStatusTransitionPath(id, 'cancelado')).toBe(
      `/orders/${id}/cancel`,
    );
  });

  it('maps the confirmado -> borrador rollback onto POST /rollback', () => {
    // The backend /rollback endpoint restores the stock that /confirm
    // decremented. See orders.service.ts TRANSITIONS table comment.
    expect(sqlOrderStatusTransitionPath(id, 'borrador')).toBe(
      `/orders/${id}/rollback`,
    );
  });

  it('rejects unknown statuses', () => {
    expect(() => sqlOrderStatusTransitionPath(id, 'unknown')).toThrow(
      CustomObjectError,
    );
  });
});