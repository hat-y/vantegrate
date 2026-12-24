// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { RelatedListPayload } from '@/core/lib/registry/relatedLists.types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../RelatedListCreateButton', () => ({ default: () => null }));
vi.mock('../OrderItemCreateButton', () => ({ default: () => null }));

import RelatedList from '../RelatedList';

const payload = {
  definition: {
    key: 'Order:customerId',
    kind: 'lookup',
    label: 'Pedidos',
    singularLabel: 'Pedido',
    slug: 'orders',
    childObjectApiName: 'Order',
    foreignKeyFieldApiName: 'customerId',
  },
  columns: [
    { apiName: 'Name', label: 'Nombre', kind: 'text' },
    { apiName: 'status', label: 'Estado', kind: 'picklist' },
  ],
  items: [{ id: 'o1', data: { Name: 'Pedido 1', status: 'draft' } }],
  total: 1,
  fields: [],
} as unknown as RelatedListPayload;

afterEach(cleanup);

describe('RelatedList', () => {
  it('shows its records in the default table, linked, with their actions', () => {
    render(<RelatedList payload={payload} parentRecordId="c1" renderRowActions={(r) => <button>Acciones de {r.id}</button>} />);
    const table = screen.getByRole('table', { name: 'Pedidos' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Número', 'Fecha', 'Productos', 'Total', 'Estado', 'Acciones']);
    expect(within(table).getByRole('link', { name: 'Pedido 1' }).getAttribute('href')).toBe('/sellium/orders/o1');
    expect(within(table).getByRole('button', { name: 'Acciones de o1' })).toBeTruthy();
  });

  it('names the records of a custom object without linking to a page that does not exist', () => {
    const custom = {
      ...payload,
      definition: { ...payload.definition, label: 'Tickets', slug: 'tickets', childObjectApiName: 'Ticket__c' },
      items: [{ id: 't1', data: { Name: 'Falla', status: 'draft' } }],
    } as unknown as RelatedListPayload;
    render(<RelatedList payload={custom} parentRecordId="c1" />);
    const table = screen.getByRole('table', { name: 'Tickets' });
    expect(within(table).getByText('Falla')).toBeTruthy();
    expect(within(table).queryByRole('link')).toBeNull();
  });
});

describe('a related list with nothing in it', () => {
  const empty = (over: Partial<typeof payload>) => {
    render(<RelatedList payload={{ ...payload, items: [], total: 0, ...over }} parentRecordId="c1" />);
    return screen.getByTestId('related-list-empty').textContent;
  };
  const label = payload.definition.label.toLocaleLowerCase('es');

  it('does not claim there are none to who may not see every one', () => {
    expect(empty({})).toBe(`No hay ${label} vinculados a este registro que puedas ver.`);
    cleanup();
    expect(empty({ seesAll: true })).toBe(`Todavía no hay ${label} vinculados a este registro.`);
  });

  it('says the same of the orders of a product', () => {
    const definition = { ...payload.definition, kind: 'by-lines' as const };
    expect(empty({ definition })).toBe('No hay pedidos con este producto que puedas ver.');
    cleanup();
    expect(empty({ definition, seesAll: true })).toBe('Este producto todavía no está en ningún pedido.');
  });
});

