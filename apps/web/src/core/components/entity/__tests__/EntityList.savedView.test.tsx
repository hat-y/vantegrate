// @vitest-environment jsdom
// sellium-records S23b: a saved view is what it says. The list applies it, the screen never writes
// it, and it changes only when the person saves it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';

const listRecords = vi.fn();
const listViewPreferences = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();
const address = vi.hoisted(() => ({ query: '' }));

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
  field('city', 'Ciudad', 'text', 1),
  field('status', 'Estado', 'picklist', 2),
];

vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: async () => FIELDS,
  listRecords: (...args: unknown[]) => listRecords(...args),
  hydrateLookupFieldOptions: async () => ({}),
  getRecord: vi.fn(),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({
  listViewPreferences: (...args: unknown[]) => listViewPreferences(...args),
}));
vi.mock('@/core/lib/registry/objectLabels', () => ({ resolveObjectLabelInfo: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: (href: string) => replace(href) }),
  usePathname: () => '/sellium/customers',
  useSearchParams: () => new URLSearchParams(address.query),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity: vi.fn() }));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn(), dialog: null }),
}));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EntityList from '../EntityList';
import { readGrants, withPermissions } from './permissionTestUtils';

const view = (over: Partial<ViewPreferenceDTO> = {}): ViewPreferenceDTO => ({
  id: 'view-1',
  userId: 'u',
  objectApiName: 'Customer',
  columns: ['Name', 'status'],
  filters: { logic: 'and', clauses: [{ field: 'status', operator: 'eq', value: 'confirmado' }] },
  sort: [{ field: 'city', direction: 'desc' }],
  density: 'comfortable',
  pageSize: 50,
  isDefault: true,
  savedByPerson: true,
  version: 3,
  createdAt: '',
  updatedAt: '',
  ...over,
});

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  address.query = '';
  listViewPreferences.mockResolvedValue([view()]);
  listRecords.mockImplementation(async () => ({
    items: [{ id: 'r1', objectId: 'obj', data: { Name: 'Ana', city: 'Rosario', status: 'confirmado' }, createdAt: '', updatedAt: '' }],
    total: 1,
    page: 1,
    pageSize: 20,
  }));
  fetchSpy.mockResolvedValue({ ok: true, status: 200, json: async () => view({ version: 4 }), text: async () => '' });
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function show(query = '') {
  cleanup();
  address.query = query;
  const node = await EntityList({
    objectKey: 'Customer',
    slug: 'customers',
    grants: readGrants('Customer', FIELDS.map((f) => f.apiName)),
    searchParams: Promise.resolve(Object.fromEntries(new URLSearchParams(query))),
  });
  await act(async () => {
    render(withPermissions(node as React.ReactElement, { apiName: 'Customer' }));
  });
}

const asked = () => listRecords.mock.lastCall![0] as Record<string, unknown>;
const written = () => new URLSearchParams(String(replace.mock.lastCall![0]).split('?')[1] ?? '');
const heads = () => screen.getAllByRole('columnheader').map((h) => h.textContent?.trim()).filter(Boolean);
const wait = () => act(() => new Promise((done) => setTimeout(done, 800)));
const notice = () => screen.queryByTestId('view-changes');

describe('a default view', () => {
  it('lists with its columns, filters, order and page size', async () => {
    await show();
    expect(asked()).toMatchObject({ filter: { status: 'confirmado' }, sort: ['-city'], pageSize: 50 });
    expect(heads()).toEqual(['Nombre', 'Estado', 'Acciones']);
    expect(screen.getByRole('button', { name: 'Quitar Estado = Confirmado' })).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it('applies its filter logic', async () => {
    listViewPreferences.mockResolvedValue([
      view({
        filters: {
          logic: 'or',
          clauses: [
            { field: 'status', operator: 'eq', value: 'borrador' },
            { field: 'city', operator: 'like', value: '%ro%' },
          ],
        },
      }),
    ]);
    await show();
    expect(asked()).toMatchObject({ filter: { status: 'borrador', city__like: '%ro%' }, filterLogic: 'OR(1,2)' });
    expect(notice()).toBeNull();
  });

  it('is not written by a click on a header, which keeps its filters', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: /Nombre/ }));
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(written().get('sort')).toBe('Name');
    expect(written().get('filter[status]')).toBe('confirmado');
  });

  it('gives way to what the address says, part by part', async () => {
    await show('filter%5Bcity%5D=Salta');
    expect(asked()).toMatchObject({ filter: { city: 'Salta' }, sort: ['-city'] });
    expect(asked().filter).toEqual({ city: 'Salta' });
    await show('sort=Name&limit=10');
    expect(asked()).toMatchObject({ filter: { status: 'confirmado' }, sort: ['Name'], pageSize: 10 });
    await show('sort=none');
    expect(asked().sort).toEqual(['-createdAt']);
  });

  it('adds no filters of its own to a link that says what it lists', async () => {
    for (const query of ['from=related&filter%5Bcity%5D=Salta', 'from=related&q=an', 'lowStock=1']) {
      await show(query);
      expect(asked().filter, query).not.toHaveProperty('status');
      expect(notice(), query).toBeNull();
    }
  });

  it('lets a person take its filters away for the visit, by chip or all at once', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Estado = Confirmado' }));
    expect(written().get('filters')).toBe('none');
    await show(written().toString());
    expect(asked().filter).toEqual({});
    expect(notice()).not.toBeNull();
    await show();
    fireEvent.click(screen.getByTestId('entity-list-clear-filters'));
    expect(written().get('filters')).toBe('none');
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('empty, offers to leave its filters out', async () => {
    listRecords.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    await show('q=zz');
    expect(screen.getByRole('link', { name: 'Quitar búsqueda y filtros' }).getAttribute('href')).toBe(
      '/sellium/customers?filters=none',
    );
  });

  it('keeps its page size out of the next page address, and an explicit 20 in it', async () => {
    listRecords.mockResolvedValue({ items: [{ id: 'r1', data: {} }], total: 500, page: 1, pageSize: 50 });
    await show();
    expect(screen.getByTestId('pagination-next').getAttribute('href')).toBe('?legacy=offset&page=2');
    await show('limit=20');
    expect(screen.getByTestId('pagination-next').getAttribute('href')).toContain('pageSize=20');
  });
});

describe('the address a header click leaves', () => {
  it('writes no view: not over the default one', async () => {
    await show('sort=Name');
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('writes no view: none is created', async () => {
    listViewPreferences.mockResolvedValue([]);
    await show('sort=Name');
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('saving', () => {
  it('says nothing while the screen is the view, nor for a search', async () => {
    await show();
    expect(notice()).toBeNull();
    await show('q=ana');
    expect(notice()).toBeNull();
  });

  it('writes only what changed, when the person asks, over the version on screen', async () => {
    await show('sort=Name');
    expect(notice()!.textContent).toContain('Lo que ves es distinto de tu vista guardada.');
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' })));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.lastCall!;
    expect(url).toBe('/api/objects/Customer/views/view-1');
    expect(init.method).toBe('PATCH');
    expect(init.headers['If-Match']).toBe('"3"');
    expect(JSON.parse(init.body)).toEqual({ sort: [{ field: 'Name', direction: 'asc' }] });
    expect(refresh).toHaveBeenCalled();
  });

  it('goes back to the view', async () => {
    await show('sort=Name&fields=Name%2Ccity');
    fireEvent.click(screen.getByRole('button', { name: 'Volver a la vista' }));
    expect(replace).toHaveBeenLastCalledWith('/sellium/customers');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('without a view, saves the whole screen as the default', async () => {
    listViewPreferences.mockResolvedValue([view({ isDefault: false })]);
    await show();
    expect(asked().filter).toEqual({});
    expect(notice()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Nombre/ }));
    await wait();
    expect(fetchSpy).not.toHaveBeenCalled();
    await show('sort=Name&fields=Name%2Ccity&filter%5Bstatus%5D=borrador');
    expect(screen.queryByRole('button', { name: 'Volver a la vista' })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Guardar vista' })));
    const [url, init] = fetchSpy.mock.lastCall!;
    expect([url, init.method]).toEqual(['/api/objects/Customer/views', 'POST']);
    expect(JSON.parse(init.body)).toEqual({
      columns: ['Name', 'city'],
      filters: { logic: 'and', clauses: [{ field: 'status', operator: 'eq', value: 'borrador' }] },
      sort: [{ field: 'Name', direction: 'asc' }],
      page_size: 20,
      is_default: true,
    });
  });

  it('keeps the columns a person chose once they save them', async () => {
    await show('fields=Name%2Ccity');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' })));
    expect(JSON.parse(fetchSpy.mock.lastCall![1].body)).toEqual({ columns: ['Name', 'city'] });
  });
});

describe('what the view cannot apply', () => {
  it('is said with the name of the field, never its value', async () => {
    listViewPreferences.mockResolvedValue([view({ droppedFilters: ['city', 'gone__c'] })]);
    await show();
    expect(
      screen.getByText(
        'Tu vista guardada tiene condiciones que no se aplicaron, sobre «Ciudad» y un campo que ya no existe: el campo cambió, se quitó o no lo podés ver.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/gone/)).toBeNull();
    await show('filter%5Bcity%5D=Salta');
    expect(screen.queryByText(/condiciones que no se aplicaron/)).toBeNull();
  });

  it('a view that could not be read is said, and nothing offers to write over it', async () => {
    listViewPreferences.mockRejectedValue(new Error('boom'));
    await show('sort=Name');
    expect(screen.getByRole('alert').textContent).toContain('No se pudo cargar tu vista guardada.');
    expect(notice()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe('a filter the server refuses', () => {
  const refuse = (code: string) =>
    listRecords.mockRejectedValue(Object.assign(new Error('Unknown filter key: priceCents'), { code, statusCode: 422 }));

  it('is told as such, in words, with the way to take the condition away', async () => {
    listViewPreferences.mockResolvedValue([]);
    refuse('INVALID_FILTER_KEY');
    await show('filter%5BpriceCents__gt%5D=10&filter%5Bstatus%5D=borrador&sort=Name');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('No se pudo aplicar el filtro');
    expect(alert.textContent).toContain('Una condición usa un campo que no existe o que no podés ver.');
    expect(document.body.textContent).not.toMatch(/priceCents|INVALID|__gt/);
    expect(screen.getByRole('button', { name: 'Quitar Condición sobre un campo que no existe o no podés ver' })).toBeTruthy();
    const href = screen.getByRole('link', { name: 'Quitar la condición' }).getAttribute('href')!;
    expect([...new URLSearchParams(href.slice(1))]).toEqual([['sort', 'Name'], ['filter[status]', 'borrador']]);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(screen.queryByTestId('entity-list-empty')).toBeNull();
  });

  it('from the saved view too, and taking it away keeps the view out', async () => {
    refuse('INVALID_FILTER_VALUE');
    await show();
    expect(screen.getByRole('alert').textContent).toContain('Revisá la comparación y el valor');
    const href = screen.getByRole('link', { name: 'Quitar los filtros' }).getAttribute('href')!;
    expect(new URLSearchParams(href.slice(1)).get('filters')).toBe('none');
    // Nothing offers to save a filter that does not work.
    await show('filter%5Bstatus%5D=otro');
    expect(notice()).toBeNull();
  });

  it('any other failure is still not a list', async () => {
    listRecords.mockRejectedValue(Object.assign(new Error('boom'), { code: 'INTERNAL_ERROR' }));
    await expect(show()).rejects.toThrow('boom');
  });
});
