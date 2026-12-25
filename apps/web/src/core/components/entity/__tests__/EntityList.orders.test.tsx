// @vitest-environment jsdom
// sellium-records S11: the columns of the list of orders and the lists the Panel opens filtered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const listRecords = vi.fn();
const getRecord = vi.fn();
const replace = vi.fn();
const address = vi.hoisted(() => ({ query: '' }));
const listFields = vi.fn();
const listViewPreferences = vi.fn();
const hydrateLookupFieldOptions = vi.fn();

vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
  hydrateLookupFieldOptions: (...args: unknown[]) => hydrateLookupFieldOptions(...args),
  getRecord: (...args: unknown[]) => getRecord(...args),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
}));
vi.mock('@/core/lib/registry/objectLabels', () => ({ resolveObjectLabelInfo: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: (href: string) => replace(href) }),
  usePathname: () => '/sellium/orders',
  useSearchParams: () => new URLSearchParams(address.query),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity: vi.fn() }));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn(), dialog: null }),
}));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EntityList from '../EntityList';
import { readGrants, withPermissions } from './permissionTestUtils';

const field = (apiName: string, label: string, kind: string, displayOrder: number) => ({
  id: apiName,
  objectId: 'obj',
  apiName,
  label,
  kind,
  required: false,
  isUnique: false,
  defaultValue: null,
  config: kind === 'picklist' ? { options: ['borrador', 'confirmado'] } : null,
  isIndexed: false,
  isActive: true,
  displayOrder,
  version: 1,
  createdAt: '',
  updatedAt: '',
});

const FIELDS = [
  field('Name', 'Nombre', 'text', 0),
  field('customerId', 'Cliente', 'lookup', 1),
  field('status', 'Estado', 'picklist', 2),
];

const row = (id: string, data: Record<string, unknown>) => ({
  id,
  objectId: 'obj',
  data: { Name: id, status: 'borrador', customerId: 'c1', ...data },
  // 01:30 UTC of the 23rd is still the 22nd in Buenos Aires.
  createdAt: '2026-12-23T01:30:00.000Z',
  updatedAt: '',
  deletedAt: null,
  createdBy: '',
  lastModifiedBy: '',
});

beforeEach(() => {
  vi.clearAllMocks();
  listFields.mockResolvedValue(FIELDS);
  listViewPreferences.mockResolvedValue([]);
  hydrateLookupFieldOptions.mockResolvedValue({ customerId: [{ value: 'c1', label: 'Lucía Gómez' }] });
  listRecords.mockResolvedValue({
    items: [
      row('ORD-2026-001', {
        lineCount: 3,
        totalCents: 9990000,
        currency: 'ARS',
        totals: [{ currency: 'ARS', totalCents: 9990000 }],
      }),
      row('ORD-2026-002', {
        lineCount: 2,
        totalCents: null,
        currency: null,
        totals: [
          { currency: 'ARS', totalCents: 1 },
          { currency: 'USD', totalCents: 1 },
        ],
      }),
      row('ORD-2026-003', { lineCount: 0, totalCents: 0, currency: null, totals: [] }),
    ],
    total: 3,
    page: 1,
    pageSize: 20,
  });
});
afterEach(() => {
  cleanup();
  address.query = '';
});

async function show(params: Record<string, string> = {}, objectKey = 'Order', slug = 'orders') {
  const node = await EntityList({
    objectKey,
    slug,
    grants: readGrants(objectKey, FIELDS.map((f) => f.apiName)),
    searchParams: Promise.resolve(params),
  });
  await act(async () => {
    render(withPermissions(node as React.ReactElement, { apiName: objectKey }));
  });
}

const heads = () =>
  screen
    .getAllByRole('columnheader')
    .map((h) => h.textContent?.trim())
    .filter((t) => t && t !== 'Acciones');
const cells = (name: string) =>
  within(screen.getByRole('link', { name }).closest('tr') as HTMLElement)
    .getAllByRole('cell')
    .map((c) => c.textContent?.trim());

describe('the list of orders', () => {
  it('shows number, client, date, products, total with currency and status', async () => {
    await show();
    expect(heads()).toEqual(['Número', 'Cliente', 'Fecha', 'Productos', 'Total', 'Estado']);
    expect(cells('ORD-2026-001')).toEqual(
      expect.arrayContaining(['Lucía Gómez', '22/12/2026', '3', '$ 99.900,00', 'Borrador']),
    );
    expect(cells('ORD-2026-002')).toEqual(expect.arrayContaining(['2', '—']));
    expect(cells('ORD-2026-003')).toEqual(expect.arrayContaining(['0', '—']));
    expect(listRecords).toHaveBeenCalledTimes(1);
  });

  it('says the total also in the card of a phone', async () => {
    const measure: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          measure.push(fn);
        }
        observe() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(375);
    try {
      await show();
      act(() => measure.forEach((fn) => fn()));
      const [card] = within(screen.getByTestId('data-table-cards')).getAllByRole('listitem');
      expect(card.textContent).toContain('$ 99.900,00');
      expect(card.textContent).toContain('Lucía Gómez');
    } finally {
      width.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps those columns when the person saved a view', async () => {
    listViewPreferences.mockResolvedValue([
      { id: 'v', isDefault: true, columns: ['Name', 'status', 'customerId'], sort: [], filters: [], pageSize: 20 },
    ]);
    await show();
    expect(heads()).toEqual(['Número', 'Cliente', 'Fecha', 'Productos', 'Total', 'Estado']);
  });

  it('leaves the columns of another object alone', async () => {
    await show({}, 'Customer', 'customers');
    expect(heads()).toEqual(['Nombre', 'Estado', 'Cliente']);
  });
});

describe('a list the Panel opened filtered', () => {
  it('asks the low-stock products, says so and offers all of them', async () => {
    await show({ lowStock: '1' }, 'Product', 'products');
    expect(listRecords).toHaveBeenCalledWith(expect.objectContaining({ lowStock: true }));
    expect(screen.getByText('Solo los productos con stock bajo.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver todos los productos' }).getAttribute('href')).toBe('/sellium/products');
  });

  it('asks everything without it', async () => {
    await show({}, 'Product', 'products');
    expect(listRecords.mock.calls[0][0].lowStock).toBeUndefined();
    expect(screen.queryByText('Solo los productos con stock bajo.')).toBeNull();
  });
});

describe('the list «Ver todos» of a related list opens', () => {
  it('says the relation as a filter with the name, and can take it away', async () => {
    address.query = 'filter%5BcustomerId%5D=c1';
    listViewPreferences.mockResolvedValue([
      { id: 'v', isDefault: true, columns: ['Name', 'status'], sort: [], filters: [], pageSize: 20 },
    ]);
    await show({ 'filter[customerId]': 'c1' });
    expect(listRecords).toHaveBeenCalledWith(expect.objectContaining({ filter: { customerId: 'c1' } }));
    expect(screen.getByRole('button', { name: /Quitar Cliente .*Lucía Gómez/ })).toBeTruthy();
    // Even with the column hidden, the name is asked for.
    const [fields, rows] = hydrateLookupFieldOptions.mock.calls[0];
    expect((fields as Array<{ apiName: string }>).map((f) => f.apiName)).toContain('customerId');
    expect(rows).toContainEqual({ data: { customerId: 'c1' } });
  });

  it('says the orders of one product and offers all of them', async () => {
    getRecord.mockResolvedValue({ id: 'p1', data: { Name: 'Taladro' } });
    await show({ productId: 'p1' });
    expect(listRecords).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p1' }));
    expect(screen.getByText('Solo los pedidos con «Taladro».')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver todos los pedidos' }).getAttribute('href')).toBe('/sellium/orders');
  });

  it('does not name a product the person cannot read', async () => {
    getRecord.mockRejectedValue(new Error('403'));
    await show({ productId: 'p1' });
    expect(screen.getByText('Solo los pedidos con un producto.')).toBeTruthy();
  });
});

describe('S23: the counted columns of the list of orders', () => {
  it.each([
    ['Fecha', 'createdAt'],
    ['Productos', 'lineCount'],
    ['Total', 'total'],
  ])('orders by «%s»: ascending, descending and none', async (head, key) => {
    for (const [sort, aria, next] of [
      [undefined, 'none', key],
      [key, 'ascending', `-${key}`],
      [`-${key}`, 'descending', undefined],
    ] as const) {
      address.query = sort ? `sort=${sort}` : '';
      replace.mockClear();
      await show(sort ? { sort } : {});
      if (sort) expect(listRecords).toHaveBeenLastCalledWith(expect.objectContaining({ sort: [sort] }));
      const header = screen.getByRole('columnheader', { name: head });
      expect(header.getAttribute('aria-sort')).toBe(aria);
      fireEvent.click(within(header).getByRole('button'));
      expect(new URL(replace.mock.lastCall![0], 'http://x').searchParams.get('sort')).toBe(next ?? null);
      cleanup();
    }
  });

  it('are offered by the filter panel, and their chips read as a person does', async () => {
    address.query = 'filter%5Btotal__gt%5D=100000&filter%5Bstatus%5D=confirmado&filter%5BcreatedAt__lt%5D=2026-12-01';
    await show({ 'filter[total__gt]': '100000', 'filter[status]': 'confirmado', 'filter[createdAt__lt]': '2026-12-01' });
    for (const chip of ['Total > 1.000,00', 'Estado = Confirmado', 'Fecha antes de 01/12/2026']) {
      expect(screen.getByRole('button', { name: `Quitar ${chip}` })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /^Filtros/ }));
    const panel = within(screen.getByRole('dialog', { name: 'Filtros' }));
    fireEvent.click(panel.getByRole('button', { name: 'Agregar condición' }));
    const fields = panel.getAllByRole('combobox', { name: /Campo de la condición/ }).at(-1)!;
    const offered = within(fields).getAllByRole('option').map((o) => o.textContent);
    expect(offered).toEqual(expect.arrayContaining(['Fecha', 'Productos', 'Total']));
    expect(offered).not.toContain('Cantidad');
  });

  it('of one product adds its units, and an order in use can be read and taken away', async () => {
    getRecord.mockResolvedValue({ id: 'p1', data: { Name: 'Taladro' } });
    address.query = 'productId=p1&from=related&sort=-productQty&q=ORD';
    await show({ productId: 'p1', from: 'related', sort: '-productQty', q: 'ORD' });
    expect(screen.getByRole('columnheader', { name: 'Cantidad' }).getAttribute('aria-sort')).toBe('descending');
    expect(screen.getByRole('button', { name: 'Quitar Búsqueda “ORD”' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Orden: Cantidad, descendente' }));
    const next = new URL(replace.mock.lastCall![0], 'http://x').searchParams;
    expect([next.get('sort'), next.get('productId')]).toEqual([null, 'p1']);
  });
});

describe('«Número»', () => {
  it('is what the filter panel and the column picker call the name of an order', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Filtros' }));
    const panel = within(screen.getByRole('dialog', { name: 'Filtros' }));
    fireEvent.click(panel.getByRole('button', { name: 'Agregar condición' }));
    const fields = within(panel.getByRole('combobox', { name: /Campo de la condición/ }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(fields).toContain('Número');
    expect(fields).not.toContain('Nombre');
    fireEvent.click(screen.getByTestId('column-picker-trigger'));
    expect(screen.queryByText('Nombre')).toBeNull();
  });

  it('is what the chip of its filter says, and other objects keep «Nombre»', async () => {
    address.query = 'filter%5BName__like%5D=%25004%25';
    await show({ 'filter[Name__like]': '%004%' });
    expect(screen.getByRole('button', { name: 'Quitar Número contiene 004' })).toBeTruthy();
    cleanup();
    await show({ 'filter[Name__like]': '%004%' }, 'Product', 'products');
    expect(screen.getByRole('button', { name: 'Quitar Nombre contiene 004' })).toBeTruthy();
  });
});

describe('the number of an order', () => {
  it('is written in the typeface of identifiers', async () => {
    await show();
    expect(screen.getByRole('link', { name: 'ORD-2026-001' }).className).toContain('font-mono');
  });

  it('and the order of a link names the column in words', async () => {
    address.query = 'from=related&sort=-createdAt';
    await show({ from: 'related', sort: '-createdAt' });
    expect(screen.getByRole('button', { name: 'Quitar Orden: Fecha, descendente' })).toBeTruthy();
    cleanup();
    await show({ from: 'related', sort: '-createdAt' }, 'Product', 'products');
    expect(screen.getByRole('button', { name: 'Quitar Orden: Fecha de creación, descendente' })).toBeTruthy();
  });
});
