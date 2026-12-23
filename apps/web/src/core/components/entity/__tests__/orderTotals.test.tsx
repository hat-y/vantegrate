// @vitest-environment jsdom
// T23: every amount of an order shows its currency; a mixed old order shows one total per currency.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';
import RelatedList from '../RelatedList';

vi.mock('../OrderItemCreateButton', () => ({ default: () => null }));
afterEach(cleanup);

const line = (id: string, name: string, unitPriceCents: number, currency: string) => ({
  id,
  objectId: 'sql:order_items',
  data: { Name: name, qty: 2, unitPriceCents, currency },
  createdAt: '',
  updatedAt: '',
  deletedAt: null,
  createdBy: '',
  lastModifiedBy: '',
});
const payload = (totals: Array<{ currency: string; totalCents: number }>, items: ReturnType<typeof line>[]) =>
  ({
    definition: {
      key: 'Order:items',
      childObjectApiName: 'Product',
      label: 'Productos',
      singularLabel: 'Producto',
      slug: 'products',
      foreignKeyFieldApiName: 'orderId',
      foreignKeyFieldLabel: 'Pedido',
      kind: 'order-items',
    },
    columns: [
      { apiName: 'Name', label: 'Producto', kind: 'text' },
      { apiName: 'unitPriceCents', label: 'Precio', kind: 'number' },
    ],
    fields: [],
    items,
    total: items.length,
    totals,
  }) as unknown as RelatedListPayload;
const show = (list: RelatedListPayload) => render(<RelatedList payload={list} parentRecordId="o1" />);
const totals = () => within(screen.getByRole('group', { name: 'Total del pedido' }));

describe('the lines of an order', () => {
  it('show the currency of each price and of the total', () => {
    show(payload([{ currency: 'USD', totalCents: 4000 }], [line('l1', 'Termo', 2000, 'USD')]));
    expect(screen.getByText('US$ 20,00')).toBeTruthy();
    expect(totals().getByText('US$ 40,00')).toBeTruthy();
    expect(screen.queryByText(/mezcla monedas/)).toBeNull();
  });

  it('a mixed order shows one total per currency and says why', () => {
    show(
      payload(
        [
          { currency: 'ARS', totalCents: 300000 },
          { currency: 'USD', totalCents: 4000 },
        ],
        [line('l1', 'Yerba', 150000, 'ARS'), line('l2', 'Termo', 2000, 'USD')],
      ),
    );
    expect(totals().getByText('$ 3.000,00')).toBeTruthy();
    expect(totals().getByText('US$ 40,00')).toBeTruthy();
    expect(totals().getByText('Este pedido mezcla monedas: cada total va por separado y no se suman.')).toBeTruthy();
    expect(totals().queryByText(/^0/)).toBeNull();
  });

  it('an order without lines shows no total', () => {
    show(payload([], []));
    expect(screen.queryByRole('group', { name: 'Total del pedido' })).toBeNull();
  });
});
