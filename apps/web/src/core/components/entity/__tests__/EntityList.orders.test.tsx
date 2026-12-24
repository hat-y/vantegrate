// @vitest-environment jsdom
// sellium-records S11: the columns of the list of orders and the lists the Panel opens filtered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

const listRecords = vi.fn();
const getRecord = vi.fn();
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
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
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
