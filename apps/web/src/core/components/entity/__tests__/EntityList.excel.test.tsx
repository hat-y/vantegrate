// @vitest-environment jsdom
/** What the list hands to «Exportar» and «Nuevo» (sellium-excel S1, S6, S7). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const listRecords = vi.fn();
const listFields = vi.fn();
const listViewPreferences = vi.fn();
const actions = vi.fn();

vi.mock('@/core/lib/customObjectsClient', async (importOriginal) => ({
  buildListQuery: (await importOriginal<typeof import('@/core/lib/customObjectsClient')>()).buildListQuery,
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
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

const field = (apiName: string, label: string, kind: string, order: number) => ({
  id: apiName, apiName, label, kind, config: {}, isActive: true, displayOrder: order, required: false,
});
const fields = [field('Name', 'Nombre', 'text', 0), field('sku', 'SKU', 'text', 1), field('priceCents', 'Precio', 'number', 2), field('currency', 'Moneda', 'picklist', 3), field('status', 'Estado', 'picklist', 4)];
const grants = ['products:read', 'products:create', 'tool.sellium-export:execute', 'tool.sellium-import:execute'];

const show = async (objectKey: string, slug: string, query: Record<string, string>, own = grants) => {
  const held = [...own, ...readGrants(objectKey, ['Name', 'sku', 'priceCents', 'currency', 'status'])];
  const element = await EntityList({ objectKey, slug, searchParams: Promise.resolve(query), grants: held });
  await act(async () => {
    render(withPermissions(element));
  });
  return actions.mock.calls.at(-1)![0] as { exportable: { query: string; total?: number } | null; importHref: string | null };
};

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  listFields.mockResolvedValue(fields);
  listViewPreferences.mockResolvedValue([]);
  listRecords.mockResolvedValue({ items: [{ id: 'r1', data: { Name: 'Taladro' }, createdAt: '2026-01-01T00:00:00Z' }], total: 5007, page: 1, pageSize: 20 });
});

describe('export and import from a list', () => {
  it('exports with the filters, search, order and visible columns of the list, never its page', async () => {
    const props = await show('Product', 'products', {
      q: 'taladro', 'filter[status]': 'activo', sort: '-priceCents', fields: 'sku,priceCents', page: '3',
    });
    const query = new URLSearchParams(props.exportable!.query);
    expect(Object.fromEntries(query)).toEqual({
      'filter[status]': 'activo', q: 'taladro', sort: '-priceCents', columns: 'Name,sku,priceCents',
    });
    expect(props.importHref).toBe('/sellium/products/import');
  });

  it('keeps each grant to its own action', async () => {
    const props = await show('Product', 'products', {}, ['products:read', 'products:create']);
    expect(props).toMatchObject({ exportable: null, importHref: null });
  });

  it('orders are only exported, with their counted columns', async () => {
    listFields.mockResolvedValue([field('Name', 'Nombre', 'text', 0), field('status', 'Estado', 'picklist', 1)]);
    const props = await show('Order', 'orders', {}, ['orders:read', 'orders:create', ...grants.slice(2)]);
    expect(new URLSearchParams(props.exportable!.query).get('columns')).toBe('Name,createdAt,lineCount,total,status');
    expect(props.importHref).toBeNull();
  });

  it('other objects get neither', async () => {
    const props = await show('Supplier', 'suppliers', {}, ['suppliers:read', 'suppliers:create', ...grants.slice(2)]);
    expect(props).toMatchObject({ exportable: null, importHref: null });
  });

  it('categories are brought in from a file and not exported', async () => {
    const own = ['categories:read', 'categories:create'];
    const props = await show('Category', 'categories', {}, [...own, ...grants.slice(2)]);
    expect(props).toMatchObject({ exportable: null, importHref: '/sellium/categories/import' });
    expect((await show('Category', 'categories', {}, own)).importHref).toBeNull();
  });
});
