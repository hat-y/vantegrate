// @vitest-environment jsdom
// standard-record-header S1-S7 on the records of any object: the same header everywhere, its
// icon, the key fields of each layout, and the status path.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FieldDefinition, FieldKind, RecordEnvelope } from '@/core/types/customObjects';
import EntityDetailHeader from '../EntityDetailHeader';
import EntityDetailView from '../EntityDetailView';
import { readGrants, withPermissions } from './permissionTestUtils';

const patch = vi.fn();
const router = { push: vi.fn(), refresh: vi.fn(), replace: vi.fn() };
const toast = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/sellium/x/rec-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../InlineEdit.actions', () => ({
  inlinePatchRecordAction: (...args: unknown[]) => patch(...args),
}));
vi.mock('../EntityForm.actions', () => ({ submitEntityFormAction: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function field(
  apiName: string,
  kind: FieldKind,
  displayOrder: number,
  label = apiName,
  config: unknown = null,
): FieldDefinition {
  return {
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind,
    config,
    displayOrder,
    required: false,
    isUnique: false,
    isIndexed: false,
    isActive: true,
    defaultValue: null,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as FieldDefinition;
}

const options = (...values: string[]) => ({ options: values });
const lookup = (objectApiName: string) => ({ objectApiName });

function record(data: Record<string, unknown>): RecordEnvelope {
  return {
    id: 'rec-1',
    objectId: 'o',
    data,
    createdAt: '2026-12-22T15:00:00.000Z',
    updatedAt: '2026-12-22T15:00:00.000Z',
    deletedAt: null,
    createdBy: '',
    lastModifiedBy: '',
  };
}

const ORDER_STATUS = options('borrador', 'confirmado', 'enviado', 'entregado', 'cancelado');
const ORDER = [
  field('customerId', 'lookup', 1, 'Cliente', lookup('Customer')),
  field('status', 'picklist', 2, 'Estado', ORDER_STATUS),
  field('notes', 'text', 3, 'Notas'),
];
const PRODUCT = [
  field('Name', 'text', 0, 'Nombre'),
  field('sku', 'text', 1, 'SKU'),
  field('slug', 'text', 2, 'Slug'),
  field('familyId', 'lookup', 3, 'Categoría', lookup('Category')),
  field('status', 'picklist', 7, 'Estado', options('activo', 'inactivo')),
  field('priceCents', 'number', 8, 'Precio'),
  field('stock', 'number', 10, 'Stock'),
  field('minStock', 'number', 11, 'Stock mínimo'),
  field('currency', 'picklist', 12, 'Moneda', options('ARS', 'USD', 'EUR')),
];
const CUSTOMER = [
  field('Name', 'text', 0, 'Nombre'),
  field('email', 'text', 1, 'Email'),
  field('phone', 'text', 2, 'Teléfono'),
  field('identificacion', 'text', 3, 'Identificación'),
  field('direccion', 'text', 4, 'Dirección'),
  field('status', 'picklist', 5, 'Estado', options('activo', 'inactivo')),
  field('notas', 'text', 6, 'Notas'),
];

const CATALOG: Record<string, FieldDefinition[]> = {
  Order: ORDER,
  Product: PRODUCT,
  Customer: CUSTOMER,
};

function grantsOf(objectKey: string, fields: FieldDefinition[], hidden: string[] = []) {
  return readGrants(
    objectKey,
    fields.map((f) => f.apiName).filter((name) => !hidden.includes(name)),
  );
}

function show(
  objectKey: string,
  data: Record<string, unknown>,
  {
    fields = CATALOG[objectKey]!,
    hidden = [] as string[],
    lookupOptions = {} as Record<string, Array<{ value: string; label: string }>>,
    grants = [] as string[],
  } = {},
) {
  return render(
    withPermissions(
      <EntityDetailHeader
        objectKey={objectKey}
        slug="x"
        record={record(data)}
        fields={fields}
        lookupOptions={lookupOptions}
        onEditClick={vi.fn()}
        onFieldSaved={vi.fn()}
        canEdit
      />,
      { apiName: objectKey, grants: [...grantsOf(objectKey, fields, hidden), ...grants] },
    ),
  );
}

/** The related list of products an order page loads, with each line's currency. */
/** The key fields as `[label, value]`. */
function keys(): Array<[string, string]> {
  const list = screen.queryByTestId('record-keys');
  if (!list) return [];
  return Array.from(list.children).map((cell) => [
    cell.querySelector('dt')!.textContent!,
    cell.querySelector('dd')!.textContent!.replace(/\u00A0/g, ' '),
  ]);
}

const icon = () => screen.getByTestId('record-icon').getAttribute('data-icon');

const orderData = {
  Name: 'ORD-2026-006',
  orderNumber: 'ORD-2026-006',
  customerId: 'c-1',
  status: 'borrador',
  totalCents: 1875000,
  items: [
    { productId: 'p-1', qty: 2 },
    { productId: 'p-2', qty: 1 },
  ],
};
const customerOptions = {
  customerId: [{ value: 'c-1', label: 'Construcciones Rosario S.R.L.' }],
};

describe('S1/S3: header of an order', () => {
  it('shows type, name, actions and Cliente, Total, Productos, Fecha', () => {
    show('Order', { ...orderData, steps: ['confirm', 'cancel'] }, { lookupOptions: customerOptions, grants: ['orders:edit'] });
    const header = screen.getByTestId('entity-detail-header');
    expect(within(header).getByText('Order')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ORD-2026-006');
    expect(keys()).toEqual([
      ['Cliente', 'Construcciones Rosario S.R.L.'],
      ['Total', '18.750,00'],
      ['Productos', '2'],
      ['Fecha', '22/12/2026'],
    ]);
    expect(
      screen.getByRole('link', { name: 'Construcciones Rosario S.R.L.' }).getAttribute('href'),
    ).toBe('/sellium/customers/c-1');
    expect(icon()).toBe('order');
  });

  it('says the currency the lines of the order store', () => {
    show('Order', {
      ...orderData,
      currency: 'USD',
      totals: [{ currency: 'USD', totalCents: 4000 }],
      totalCents: 4000,
    });
    expect(keys()[1]).toEqual(['Total', 'US$ 40,00']);
  });

  it('shows one total per currency for an old mixed order, never a sum', () => {
    show('Order', {
      ...orderData,
      totalCents: null,
      totals: [
        { currency: 'ARS', totalCents: 300000 },
        { currency: 'USD', totalCents: 4000 },
      ],
    });
    expect(keys()[1]).toEqual(['Total', '$ 3.000,00US$ 40,00']);
  });

  it('links the customer only with a real name: a failed read says why', () => {
    show('Order', orderData, {
      lookupOptions: {
        customerId: [
          { value: 'c-1', label: 'No tenés permiso para verlo', unresolved: true } as {
            value: string;
            label: string;
          },
        ],
      },
    });
    expect(keys()[0]).toEqual(['Cliente', 'No tenés permiso para verlo']);
    expect(within(screen.getByTestId('record-keys')).queryByRole('link')).toBeNull();
  });

  it('keeps the order actions among the header actions; its path is only shown', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetch);
    show('Order', { ...orderData, steps: ['confirm', 'cancel'] }, { grants: ['orders:edit'] });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/orders/rec-1/actions/confirm', { method: 'POST' }),
    );
    expect(within(screen.getByRole('list', { name: 'Estado' })).queryByRole('button')).toBeNull();
  });

  it('never shows the id of a customer whose name could not be read', () => {
    show('Order', orderData);
    expect(keys()[0]).toEqual(['Cliente', 'No disponible']);
  });
});

describe('S3: the other layouts', () => {
  it('a product: Precio, Stock, Stock mínimo, SKU and Categoría', () => {
    show(
      'Product',
      { Name: 'Casco', sku: 'BRV-006', priceCents: 1875000, stock: 20, minStock: 6, familyId: 'f-1' },
      { lookupOptions: { familyId: [{ value: 'f-1', label: 'Seguridad industrial' }] } },
    );
    expect(keys()).toEqual([
      ['Precio', '18.750,00'],
      ['Stock', '20'],
      ['Stock mínimo', '6'],
      ['SKU', 'BRV-006'],
      ['Categoría', 'Seguridad industrial'],
    ]);
    expect(screen.getByRole('link', { name: 'Seguridad industrial' })).toBeTruthy();
    expect(icon()).toBe('product');
  });

  it('a customer: Correo, Teléfono and the next useful fields', () => {
    show('Customer', { Name: 'Lucía', email: 'lucia@example.com', phone: '+54 341', identificacion: '20-1' });
    expect(keys()).toEqual([
      ['Correo', 'lucia@example.com'],
      ['Teléfono', '+54 341'],
      ['Identificación', '20-1'],
    ]);
    expect(icon()).toBe('customer');
  });

  it('any other object: its first five useful fields, with the neutral icon', () => {
    const fields = [
      field('Name', 'text', 0, 'Nombre'),
      field('status', 'picklist', 1, 'Estado', options('a', 'b')),
      field('slug', 'text', 2, 'Slug'),
      field('notas', 'text', 3, 'Notas'),
      field('Resumen__c', 'text', 4, 'Cuerpo', { maxLength: 1000 }),
      field('Zona', 'text', 5, 'Zona'),
      field('Etapa', 'picklist', 6, 'Etapa', { options: [{ value: 'x', label: 'Exploración' }] }),
      field('Cupo', 'number', 7, 'Cupo'),
      field('Vence', 'date', 8, 'Vence'),
      field('Activo', 'boolean', 9, 'Activo'),
      field('Sexto', 'text', 10, 'Sexto'),
    ];
    show(
      'Contract',
      { Name: 'C-1', Zona: 'Sur', Etapa: 'x', Cupo: 1200, Activo: false, Sexto: 'no' },
      { fields },
    );
    expect(keys()).toEqual([
      ['Zona', 'Sur'],
      ['Etapa', 'Exploración'],
      ['Cupo', '1.200'],
      ['Vence', '—'],
      ['Activo', 'No'],
    ]);
    expect(icon()).toBe('record');
  });
});

describe('S4: permissions, empties and inline edits', () => {
  it('leaves out a field the person cannot read and counts five among the readable ones', () => {
    show('Product', { Name: 'Casco' }, { hidden: ['priceCents'] });
    expect(keys().map(([label]) => label)).toEqual(['Stock', 'Stock mínimo', 'SKU', 'Categoría']);
    expect(keys().every(([, value]) => value === '—')).toBe(true);
  });

  it('follows an inline edit without reloading', async () => {
    const fields = [
      field('Name', 'text', 0, 'Nombre'),
      field('Zona', 'text', 1, 'Zona'),
    ];
    patch.mockResolvedValue({ kind: 'ok', nextValue: 'Norte' });
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Contract"
          slug="x"
          recordId="rec-1"
          record={record({ Name: 'C-1', Zona: 'Sur' })}
          fields={fields}
        />,
        {
          apiName: 'Contract',
          grants: [...grantsOf('Contract', fields), 'contract:edit', 'contract.Zona:edit'],
        },
      ),
    );
    expect(keys()).toEqual([['Zona', 'Sur']]);
    fireEvent.click(screen.getByTestId('inline-detail-Zona-trigger'));
    const input = await screen.findByDisplayValue('Sur');
    fireEvent.change(input, { target: { value: 'Norte' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(keys()).toEqual([['Zona', 'Norte']]));
  });
});

describe('S7: cancelled is not one more step', () => {
  const steps = () =>
    within(screen.getByRole('list', { name: 'Estado' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);

  it('is left out of the path of a live order', () => {
    show('Order', orderData);
    expect(steps()).toEqual(['Borrador', 'Confirmado', 'Enviado', 'Entregado']);
  });

  it('replaces the path by one segment', () => {
    show('Order', { ...orderData, status: 'cancelado' });
    expect(steps()).toEqual(['Cancelado — sin pasos siguientes']);
    expect(screen.queryByRole('button', { name: 'Borrador' })).toBeNull();
  });
});

describe('what the header already did', () => {
  const stage = [
    field('Name', 'text', 0, 'Nombre'),
    field('status', 'picklist', 1, 'Estado', options('uno', 'dos')),
  ];

  it('changes the status from the path after confirming; Escape gives it up', async () => {
    patch.mockResolvedValue({ kind: 'ok', nextValue: 'dos' });
    show('Contract', { Name: 'C-1', status: 'uno' }, { fields: stage, grants: ['contract:edit', 'contract.status:edit'] });
    const step = screen.getByRole('button', { name: 'Dos' });
    fireEvent.click(step);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Marcar como estado actual' })).toBeNull();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(step);
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como estado actual' }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(expect.objectContaining({ fieldApiName: 'status', value: 'dos' })),
    );
    expect(toast).toHaveBeenCalledWith({ type: 'success', title: 'Estado actualizado' });
  });

  it('offers no step without the grant to edit the status', () => {
    show('Contract', { Name: 'C-1', status: 'uno' }, { fields: stage });
    expect(screen.queryByRole('button', { name: 'Dos' })).toBeNull();
  });

  it('keeps breadcrumbs, delete in the actions menu and E to edit', () => {
    const edit = vi.fn();
    render(
      withPermissions(
        <EntityDetailHeader
          objectKey="Customer"
          slug="customers"
          record={record({ Name: 'Lucía' })}
          fields={CUSTOMER}
          onEditClick={edit}
          canEdit
        />,
      ),
    );
    const crumbs = screen.getByRole('navigation', { name: 'Migas de pan' });
    expect(within(crumbs).getByRole('link').getAttribute('href')).toBe('/sellium/customers');
    expect(crumbs.textContent).toContain('Lucía');
    fireEvent.keyDown(document.body, { key: 'e' });
    expect(edit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones' }));
    expect(screen.getByRole('menuitem', { name: 'Eliminar' })).toBeTruthy();
  });
});

describe('G7: money says its currency, and only the one it has', () => {
  const price = (data: Record<string, unknown>, hidden: string[] = []) => {
    show('Product', { Name: 'Casco', priceCents: 9990000, ...data }, { hidden });
    return keys()[0]![1];
  };

  it('writes the price with the currency of the product, as the documents do', () => {
    expect(price({ currency: 'ARS' })).toBe('$ 99.900,00');
    cleanup();
    expect(price({ currency: 'USD', priceCents: 1000 })).toBe('US$ 10,00');
  });

  it('says no currency for a product without one or one the person cannot read', () => {
    expect(price({})).toBe('99.900,00');
    cleanup();
    expect(price({ currency: 'USD' }, ['currency'])).toBe('99.900,00');
  });

  it('says no currency for the total of an order, which does not have its own yet', () => {
    show('Order', orderData);
    expect(keys()[1]![1]).toBe('18.750,00');
  });
});

describe('G6: the next step of an order is its primary action', () => {
  const variants = () =>
    ['entity-detail-edit', 'order-action-confirm', 'order-action-ship', 'order-action-deliver', 'order-action-cancel', 'order-action-rollback']
      .map((id) => [id, screen.queryByTestId(id)?.getAttribute('data-variant')])
      .filter(([, variant]) => variant !== undefined);

  it.each([
    ['borrador', [['entity-detail-edit', 'secondary'], ['order-action-confirm', 'primary'], ['order-action-cancel', 'secondary']]],
    ['confirmado', [['entity-detail-edit', 'secondary'], ['order-action-ship', 'primary'], ['order-action-cancel', 'secondary'], ['order-action-rollback', 'secondary']]],
    ['enviado', [['entity-detail-edit', 'secondary'], ['order-action-deliver', 'primary']]],
    ['entregado', [['entity-detail-edit', 'primary']]],
    ['cancelado', [['entity-detail-edit', 'primary']]],
  ])('%s', (status, expected) => {
    const steps: Record<string, string[]> = {
      borrador: ['confirm', 'cancel'],
      confirmado: ['ship', 'cancel', 'rollback'],
      enviado: ['deliver'],
    };
    show('Order', { ...orderData, status, steps: steps[status] }, { grants: ['orders:edit', 'orders:modify_all'] });
    expect(variants()).toEqual(expected);
  });

  it('keeps Editar primary for who cannot move the order', () => {
    show('Order', orderData);
    expect(variants()).toEqual([['entity-detail-edit', 'primary']]);
  });
});
