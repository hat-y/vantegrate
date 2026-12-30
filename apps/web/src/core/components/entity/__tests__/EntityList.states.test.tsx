// @vitest-environment jsdom
/** The lists of Sellium (sellium-excel S8): states with counts, code under the name, «$», stock. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

const listRecords = vi.fn();
const countRecords = vi.fn();
const listFields = vi.fn();
const listViewPreferences = vi.fn();
const actions = vi.fn();

vi.mock('@/core/lib/customObjectsClient', async (importOriginal) => ({
  buildListQuery: (await importOriginal<typeof import('@/core/lib/customObjectsClient')>()).buildListQuery,
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
  countRecords: (...args: unknown[]) => countRecords(...args),
  hydrateLookupFieldOptions: async () => ({}),
  getRecord: vi.fn(),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({ listViewPreferences: () => listViewPreferences() }));
vi.mock('@/core/lib/registry/objectLabels', () => ({ resolveObjectLabelInfo: async () => ({}) }));
vi.mock('@/core/modules/sellium/excel/ListActions', () => ({
  default: (props: unknown) => {
    actions(props);
    return null;
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sellium/products',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity: vi.fn() }));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({ useConfirm: () => ({ showConfirm: vi.fn(), dialog: null }) }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EntityList from '../EntityList';
import { readGrants, withPermissions } from './permissionTestUtils';

const field = (apiName: string, label: string, kind: string, order: number, config: object = {}) => ({
  id: apiName, apiName, label, kind, config, isActive: true, displayOrder: order, required: false,
});
const active = field('status', 'Estado', 'picklist', 9, { options: ['activo', 'inactivo'] });
const PRODUCT = [field('Name', 'Nombre', 'text', 0), field('sku', 'SKU', 'text', 1), field('priceCents', 'Precio', 'number', 2), field('stock', 'Stock', 'number', 3), field('minStock', 'Stock mínimo', 'number', 4), active];
const CUSTOMER = [field('Name', 'Nombre', 'text', 0), field('email', 'Email', 'text', 1), field('identificacion', 'Identificación', 'text', 2), active];
const ORDER = [field('Name', 'Nombre', 'text', 0), field('status', 'Estado', 'picklist', 1, { options: ['borrador', 'confirmado'] })];

const product = (id: string, data: object) => ({
  id, data: { Name: id, sku: `BRV-${id}`, priceCents: 1299050, currency: 'ARS', stock: 30, minStock: 5, status: 'activo', ...data },
  createdAt: '2026-01-01T00:00:00Z',
});

/** The server: the page of rows, and a total per question. */
let rows: unknown[];
let total: (input: Record<string, unknown>) => number;

const show = async (objectKey: string, slug: string, fields: typeof PRODUCT, query: Record<string, string> = {}, names?: string[]) => {
  listFields.mockResolvedValue(fields);
  const grants = [...readGrants(objectKey, names ?? [...fields.map((f) => f.apiName), 'currency']), 'tool.sellium-export:execute'];
  const element = await EntityList({ objectKey, slug, searchParams: Promise.resolve(query), grants });
  await act(async () => {
    render(withPermissions(element));
  });
};
const states = () => within(screen.getByRole('navigation', { name: 'Estados' })).getAllByRole('link');
const stateText = () => states().map((s) => s.textContent);
const exported = () => new URLSearchParams(actions.mock.calls.at(-1)![0].exportable.query);

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  listViewPreferences.mockResolvedValue([]);
  rows = [product('007', {}), product('002', { stock: 3 }), product('001', { stock: 0 }), product('009', { stock: 2, status: 'inactivo' })];
  total = (input) => {
    if (input.lowStock) return 38;
    const filter = (input.filter ?? {}) as Record<string, string>;
    if (filter.stock__lte === '0') return 12;
    if (filter.status === 'activo') return 4861;
    if (filter.status === 'inactivo') return 146;
    return 5007;
  };
  listRecords.mockImplementation(async (input: Record<string, unknown>) => ({ items: rows, total: total(input), page: 1, pageSize: 20 }));
  countRecords.mockImplementation(async (input: Record<string, unknown>) => total(input));
});

describe('states with their counts', () => {
  it('products: the counts the server gives, each a link to its list', async () => {
    await show('Product', 'products', PRODUCT);
    expect(stateText()).toEqual(['Todos 5.007', 'Activos 4.861', 'Inactivos 146', 'Stock bajo 38', 'Sin stock 12']);
    expect(states()[0].getAttribute('aria-current')).toBe('true');
    expect(states().map((s) => s.getAttribute('href'))).toEqual([
      '/sellium/products', '/sellium/products?state=activo', '/sellium/products?state=inactivo',
      '/sellium/products?state=low', '/sellium/products?state=out',
    ]);
  });

  it('gives each state the dot of its meaning', async () => {
    await show('Product', 'products', PRODUCT);
    expect(states().map((s) => s.querySelector('[aria-hidden="true"]')?.className.match(/bg-[a-z-]+/)?.[0] ?? null)).toEqual([
      null, 'bg-primary', 'bg-text-muted', 'bg-status-warning', 'bg-status-danger',
    ]);
  });

  it('counts and lists with the search and filters in use, and keeps them in the links', async () => {
    await show('Product', 'products', PRODUCT, { q: 'taladro', 'filter[priceCents__gt]': '100', state: 'out', page: '3' });
    expect(listRecords.mock.calls[0][0]).toMatchObject({ q: 'taladro', filter: { priceCents__gt: '100', stock__lte: '0' } });
    expect(countRecords.mock.calls.map((c) => c[0].q)).toEqual(Array(5).fill('taladro'));
    // Each state on its own: «Todos» without the chosen one.
    expect(countRecords.mock.calls[0][0].filter).toEqual({ priceCents__gt: '100' });
    expect(states()[4].getAttribute('aria-current')).toBe('true');
    expect(states()[1].getAttribute('href')).toBe('/sellium/products?q=taladro&filter%5BpriceCents__gt%5D=100&state=activo');
    // What «Exportar» takes is the same question.
    expect(exported().get('filter[stock__lte]')).toBe('0');
  });

  it('adds the state to a filter logic without changing what it says', async () => {
    await show('Product', 'products', PRODUCT, {
      'filter[priceCents__gt]': '100', 'filter[stock__gt]': '1', filterLogic: 'OR(1,2)', state: 'activo',
    });
    expect(listRecords.mock.calls[0][0]).toMatchObject({ filterLogic: 'AND(OR(1,2),3)' });
  });

  it('a filter on the same field is kept beside the state', async () => {
    await show('Product', 'products', PRODUCT, { 'filter[status]': 'inactivo', state: 'activo' });
    expect(listRecords.mock.calls[0][0].filter).toEqual({ status: 'inactivo', status__in: 'activo' });
  });

  it('a count that fails is unknown, never zero', async () => {
    countRecords.mockImplementation(async (input: Record<string, unknown>) => {
      if (input.lowStock) throw new Error('boom');
      return total(input);
    });
    await show('Product', 'products', PRODUCT);
    expect(stateText()[3]).toBe('Stock bajo —');
  });

  it('customers and orders take theirs from their own status, through the same list', async () => {
    await show('Customer', 'customers', CUSTOMER);
    expect(stateText().map((t) => t!.replace(/ [\d.]+$/, ''))).toEqual(['Todos', 'Activos', 'Inactivos']);
    cleanup();
    await show('Order', 'orders', ORDER);
    expect(stateText().map((t) => t!.replace(/ [\d.]+$/, ''))).toEqual(['Todos', 'Borradores', 'Confirmados']);
  });

  it('the Panel link shows «Stock bajo» chosen, and the others leave it', async () => {
    await show('Product', 'products', PRODUCT, { lowStock: '1' });
    expect(states()[3].getAttribute('aria-current')).toBe('true');
    expect(states()[0].getAttribute('href')).toBe('/sellium/products');
    expect(countRecords.mock.calls[0][0].lowStock).toBeUndefined();
  });

  it('offers no state on a field the person cannot read, and none to other objects', async () => {
    await show('Product', 'products', PRODUCT, {}, ['Name', 'sku', 'priceCents', 'status']);
    expect(stateText().map((t) => t!.replace(/ [\d.]+$/, ''))).toEqual(['Todos', 'Activos', 'Inactivos']);
    cleanup();
    await show('Category', 'categories', CUSTOMER);
    expect(screen.queryByRole('navigation', { name: 'Estados' })).toBeNull();
  });
});

describe('the footer of a search', () => {
  const footer = () => screen.getByTestId('pagination-count').textContent;
  beforeEach(() => {
    listRecords.mockImplementation(async () => ({ items: rows, nextCursor: 'c2', pageSize: 20 }));
  });

  it('says the count of the list on screen, with no request of its own', async () => {
    total = (input) => (input.q ? 72 : 5007);
    await show('Product', 'products', PRODUCT, { q: 'nitrilo' });
    expect(footer()).toBe('72 registros');
    expect(countRecords).toHaveBeenCalledTimes(5);
  });

  it('takes the count of the chosen state', async () => {
    await show('Product', 'products', PRODUCT, { q: 'nitrilo', state: 'out' });
    expect(footer()).toBe('12 registros');
  });

  it('a count that fails is not said: only what the page holds', async () => {
    countRecords.mockRejectedValue(new Error('boom'));
    await show('Product', 'products', PRODUCT, { q: 'nitrilo' });
    expect(footer()).toBe('4 en esta página');
  });

  it('takes no count that answers another question', async () => {
    // «Stock bajo» from the Panel together with a state: no button counts the two.
    await show('Product', 'products', PRODUCT, { q: 'nitrilo', lowStock: '1', state: 'activo' });
    expect(footer()).toBe('4 en esta página');
  });
});

describe('an empty list of low stock', () => {
  const empty = () => within(screen.getByTestId('entity-list-empty'));

  it('has a way out in the empty message too, and none without a search or filter', async () => {
    rows = [];
    total = () => 0;
    await show('Product', 'products', PRODUCT, { lowStock: '1' });
    expect(empty().getByRole('link', { name: 'Quitar búsqueda y filtros' }).getAttribute('href')).toBe('/sellium/products');
    expect(screen.getByRole('link', { name: 'Ver todos los productos' })).toBeTruthy();
    cleanup();
    await show('Product', 'products', PRODUCT);
    expect(empty().queryByRole('link', { name: 'Quitar búsqueda y filtros' })).toBeNull();
  });
});

describe('a row', () => {
  const cells = (name: string) => within(screen.getByRole('row', { name: new RegExp(name) }));

  it('has the code under the name instead of a column, and «$» for pesos', async () => {
    await show('Product', 'products', PRODUCT);
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).not.toContain('SKU');
    const name = screen.getByRole('link', { name: '007' }).closest('td')!;
    expect(name.textContent).toBe('007BRV-007');
    expect(screen.getByRole('table').textContent).toContain('$ 12.990,50');
    expect(screen.getByRole('table').textContent).not.toContain('ARS');
    // Exported as a column: it is on screen.
    expect(exported().get('columns')!.split(',').slice(0, 2)).toEqual(['Name', 'sku']);
  });

  it('taking the code out of the columns does not bring another in', async () => {
    await show('Product', 'products', [...PRODUCT, field('subcategory', 'Tipo', 'text', 20)]);
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).not.toContain('Tipo');
  });

  it('keeps the code as a column when the person chose it', async () => {
    await show('Product', 'products', PRODUCT, { fields: 'sku,priceCents' });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toContain('SKU');
    expect(screen.getByRole('link', { name: '007' }).closest('td')!.textContent).toBe('007');
  });

  it('marks no stock and low stock of an active product', async () => {
    await show('Product', 'products', PRODUCT);
    expect(cells('001').getByText('Sin stock')).toBeTruthy();
    expect(cells('002').getByText('Quedan 3')).toBeTruthy();
    expect(cells('007').queryByText(/Quedan/)).toBeNull();
    // The server does not count an inactive one as low.
    expect(cells('009').queryByText(/Quedan/)).toBeNull();
  });

  it('a customer has its identification under the name', async () => {
    rows = [{ id: 'c1', data: { Name: 'Ana', identificacion: '30-7000-1', status: 'activo' }, createdAt: '2026-01-01T00:00:00Z' }];
    await show('Customer', 'customers', CUSTOMER);
    expect(screen.getByRole('link', { name: 'Ana' }).closest('td')!.textContent).toBe('Ana30-7000-1');
  });
});

describe('a state that cannot be added to the filters', () => {
  it('is said, and the list, the counts, the export and the buttons show every state', async () => {
    const filters = { 'filter[status]': 'inactivo', 'filter[status__in]': 'inactivo' };
    await show('Product', 'products', PRODUCT, { ...filters, state: 'activo' });
    expect(screen.getByRole('status').textContent).toContain('No se pudo sumar «Activos» a tus filtros: se ven todos los estados.');
    expect(listRecords.mock.calls[0][0].filter).toEqual({ status: 'inactivo', status__in: 'inactivo' });
    expect(exported().get('filter[status]')).toBe('inactivo');
    expect(states().filter((s) => s.getAttribute('aria-current')).map((s) => s.textContent)).toEqual([expect.stringMatching(/^Todos/)]);
    expect(screen.getByRole('link', { name: 'Quitar el estado' }).getAttribute('href')).not.toContain('state=');
  });

  it('says nothing when the state is applied', async () => {
    await show('Product', 'products', PRODUCT, { state: 'activo' });
    expect(screen.queryByText(/No se pudo sumar/)).toBeNull();
  });
});
