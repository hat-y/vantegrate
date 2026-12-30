// @vitest-environment jsdom
import { pluralLabelEs } from '@/core/lib/registry/entityLabels';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const listFields = vi.fn();
const listRecords = vi.fn();
const replace = vi.fn();
let search = '';

vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: (...a: unknown[]) => listFields(...a),
  listRecords: (...a: unknown[]) => listRecords(...a),
  hydrateLookupFieldOptions: vi.fn().mockResolvedValue({
    familyId: [{ value: 'c1', label: 'Pinturas' }],
  }),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({
  listViewPreferences: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/core/lib/registry/objectLabels', () => ({
  resolveObjectLabelInfo: vi.fn().mockResolvedValue({}),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace }),
  usePathname: () => '/sellium/things',
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity: vi.fn() }));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(false), dialog: null }),
}));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EntityList from '../EntityList';
import { readGrants, withPermissions } from './permissionTestUtils';

type Spec = [apiName: string, label: string, kind: string, config?: Record<string, unknown>];

const fieldsOf = (specs: Spec[]) =>
  specs.map(([apiName, label, kind, config], i) => ({
    id: `f-${apiName}`,
    objectId: 'o',
    apiName,
    label,
    kind,
    required: false,
    isUnique: false,
    defaultValue: null,
    config: config ?? null,
    isIndexed: false,
    isActive: true,
    displayOrder: i,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(apiName === 'imageKeys' ? { systemFilled: 'files' } : {}),
  }));

const max = (maxLength: number) => ({ maxLength });
const status: Spec = ['status', 'Estado', 'picklist', { options: ['activo', 'inactivo'] }];

const PRODUCT: Spec[] = [
  ['Name', 'Nombre', 'text'],
  ['sku', 'SKU', 'text', max(60)],
  ['slug', 'Slug', 'text', max(80)],
  ['familyId', 'Categoría', 'lookup', { objectApiName: 'Category' }],
  ['subcategory', 'Tipo', 'text', max(60)],
  ['shortDescription', 'Resumen', 'text', max(200)],
  ['longDescription', 'Detalle', 'text', max(2000)],
  status,
  ['priceCents', 'Precio', 'number'],
  ['currency', 'Moneda', 'picklist', { options: [{ value: 'ARS', label: 'ARS — Peso argentino' }] }],
  ['stock', 'Stock', 'number'],
  ['minStock', 'Stock mínimo', 'number'],
  ['imageKeys', 'Imágenes', 'text', max(2000)],
];

const CUSTOMER: Spec[] = [
  ['Name', 'Nombre', 'text'],
  ['email', 'Email', 'text', max(120)],
  ['phone', 'Teléfono', 'text', max(40)],
  ['identificacion', 'Identificación', 'text', max(40)],
  ['direccion', 'Dirección', 'text', max(200)],
  status,
  ['notas', 'Notas', 'text', max(1000)],
];

const CUSTOM: Spec[] = [
  ['Name', 'Nombre', 'text'],
  ['slug__c', 'Slug', 'text'],
  ['descripcion__c', 'Descripción', 'text'],
  ['historia__c', 'Historia', 'text', max(4000)],
  ['codigo__c', 'Código', 'text', max(255)],
  ['foto__c', 'Foto', 'image'],
  ['alta__c', 'Alta', 'date'],
  ['cupo__c', 'Cupo', 'number'],
];

const record = (id: string, data: Record<string, unknown>) => ({
  id,
  objectId: 'o',
  data,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  createdBy: 'u',
  lastModifiedBy: 'u',
});

const product = record('p1', {
  Name: 'Taladro',
  sku: '',
  familyId: 'c1',
  status: 'activo',
  priceCents: 18999900,
  currency: 'ARS',
  stock: 4,
});

async function renderList(
  specs: Spec[],
  items: unknown[],
  searchParams: Record<string, string> = {},
  envelope: Record<string, unknown> = { total: items.length, page: 1, pageSize: 20 },
  objectKey = 'Thing',
  extraGrants: string[] = [],
) {
  const fields = fieldsOf(specs);
  listFields.mockResolvedValue(fields);
  listRecords.mockResolvedValue({ items, ...envelope });
  search = new URLSearchParams(searchParams).toString();
  const jsx = await EntityList({
    grants: [...readGrants(objectKey, fields.map((f) => f.apiName)), ...extraGrants],
    objectKey,
    slug: 'things',
    searchParams: Promise.resolve(searchParams),
  });
  await act(async () => {
    render(withPermissions(jsx as React.ReactElement));
  });
}

const headers = () =>
  screen
    .getAllByRole('columnheader')
    .map((th) => th.textContent)
    .filter((text) => text && text !== 'Acciones');

function phone() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private fn: () => void) {}
      observe(el: Element) {
        Object.defineProperty(el, 'clientWidth', { configurable: true, value: 358 });
        this.fn();
      }
      disconnect() {}
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => {
    cleanup();
  });
  vi.unstubAllGlobals();
});

describe('nothing to list', () => {
  it.each([
    ['creates and sees all', ['customers:create', 'customers:view_all'], 'Todavía no hay {}', 'Creá el primero con + Nuevo.'],
    ['creates, sees some', ['customers:create'], 'No hay {} que puedas ver', 'Creá uno con + Nuevo.'],
    ['reads all', ['customers:view_all'], 'Todavía no hay {}', ''],
    ['reads some', [], 'No hay {} que puedas ver', ''],
  ])('says it by what the person may do and see: %s', async (_name, grants, title, invite) => {
    await renderList(CUSTOMER, [], {}, { total: 0, page: 1, pageSize: 20 }, 'Customer', grants);
    expect(screen.getByTestId('entity-list-empty').textContent).toBe(title.replace('{}', pluralLabelEs('Customer').toLowerCase()) + invite);
    expect(screen.queryByRole('link', { name: 'Quitar búsqueda y filtros' })).toBeNull();
  });

  it.each([{ q: 'zzz' }, { 'filter[status]': 'inactivo' }])('says nothing matches %o and offers to clear it', async (params) => {
    await renderList(CUSTOMER, [], params as unknown as Record<string, string>);
    const empty = screen.getByTestId('entity-list-empty');
    expect(empty.textContent).toContain('No encontramos resultados');
    expect(empty.textContent).not.toContain('Creá el primero');
    expect(screen.getByRole('link', { name: 'Quitar búsqueda y filtros' }).getAttribute('href')).toBe('/sellium/things');
  });
});

describe('default columns', () => {
  it('keeps the useful product fields and leaves identifiers and long texts out', async () => {
    await renderList(PRODUCT, [product]);
    expect(headers()).toEqual(['Nombre', 'Estado', 'SKU', 'Categoría', 'Precio', 'Stock']);
    expect(screen.getByRole('table').textContent).toContain('$ 189.999,00');
  });

  it('keeps contact data of a customer and drops the address and notes', async () => {
    await renderList(CUSTOMER, [record('c1', { Name: 'Ana', status: 'activo' })]);
    expect(headers()).toEqual(['Nombre', 'Estado', 'Email', 'Teléfono', 'Identificación']);
  });

  it('gives a custom object the same rules from its field metadata', async () => {
    await renderList(CUSTOM, [record('x1', { Name: 'Uno' })]);
    expect(headers()).toEqual(['Nombre', 'Código', 'Alta', 'Cupo']);
  });

  it('respects explicit ?fields= and shows the currency code there', async () => {
    await renderList(PRODUCT, [product], { fields: 'slug,priceCents,currency' });
    expect(headers()).toEqual(['Nombre', 'Slug', 'Precio', 'Moneda']);
    const table = screen.getByRole('table').textContent;
    expect(table).not.toContain('Peso argentino');
    // Always «$» for pesos, with the currency column too.
    expect(table).toContain('$ 189.999,00');
  });
});

describe('list footer', () => {
  it('counts once', async () => {
    await renderList(PRODUCT, [product]);
    expect(screen.getAllByText(/registros?\b/)).toHaveLength(1);
    expect(screen.getByTestId('pagination-count').textContent).toBe('Mostrando 1–1 de 1 registro');
  });

  it('without a total offers next and back to the start', async () => {
    await renderList(PRODUCT, [product], { cursor: 'c1' }, { nextCursor: 'c2', pageSize: 20 });
    expect(screen.getByTestId('pagination-count').textContent).toBe('1 en esta página');
    expect(screen.getByRole('link', { name: 'Inicio' }).getAttribute('href')).toBe('?');
    expect(screen.getByRole('link', { name: 'Siguiente' }).getAttribute('href')).toBe('?cursor=c2');
  });
});

describe('phone block', () => {
  it('lists up to three fields that have a value, never empty ones', async () => {
    phone();
    await renderList(PRODUCT, [product]);
    const item = screen.getByRole('listitem');
    expect(item.textContent).toContain('Taladro');
    expect(item.textContent).toContain('Activo');
    expect([...item.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([
      'Categoría',
      'Precio',
      'Stock',
    ]);
    expect(item.textContent).not.toContain('—');
  });
});

describe('table behaviour kept', () => {
  it('writes the sort to the URL, adding a key with shift', async () => {
    await renderList(PRODUCT, [product], { sort: 'sku' });
    fireEvent.click(screen.getByRole('button', { name: 'Stock' }), { shiftKey: true });
    expect(replace.mock.calls.at(-1)![0]).toContain('sort=sku%2Cstock');
  });

  it('selects rows and shows the bulk bar', async () => {
    await renderList(PRODUCT, [product]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar todos en esta página' }));
    expect(screen.getByTestId('entity-list-bulk-bar').textContent).toContain('1 seleccionado');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar selección' }));
    expect(screen.queryByTestId('entity-list-bulk-bar')).toBeNull();
  });
});

describe('the pictures of the products in the list', () => {
  const rows = [
    { ...product, pictures: ['a', 'b'] },
    { ...record('p2', { Name: 'Lija' }), pictures: [] as string[] },
  ];

  it('shows none: they are seen inside the record', async () => {
    await renderList(PRODUCT, rows, {}, { total: 2, page: 1, pageSize: 20 }, 'Product');
    expect(screen.getAllByText('Taladro').length).toBeGreaterThan(0);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByTestId('picture-empty')).toBeNull();
  });

  it('never has a column of picture keys, even when a saved view or the address asks for it', async () => {
    await renderList(PRODUCT, rows, { fields: 'sku,imageKeys' }, { total: 2, page: 1, pageSize: 20 }, 'Product');
    expect(screen.queryByText('Imágenes')).toBeNull();
    expect(screen.getAllByText('SKU').length).toBeGreaterThan(0);
  });
});
