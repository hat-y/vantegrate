// @vitest-environment jsdom
/** A list on a phone (design/listas-excel/05): one summary per record. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';

const listRecords = vi.fn();
const listFields = vi.fn();
const lookups = vi.fn();

vi.mock('@/core/lib/customObjectsClient', async (importOriginal) => ({
  buildListQuery: (await importOriginal<typeof import('@/core/lib/customObjectsClient')>()).buildListQuery,
  countRecords: async () => 1,
  listFields: (...args: unknown[]) => listFields(...args),
  listRecords: (...args: unknown[]) => listRecords(...args),
  hydrateLookupFieldOptions: (...args: unknown[]) => lookups(...args),
  getRecord: vi.fn(),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({ listViewPreferences: async () => [] }));
vi.mock('@/core/lib/registry/objectLabels', () => ({ resolveObjectLabelInfo: async () => ({}) }));
vi.mock('@/core/modules/sellium/excel/ListActions', () => ({ default: () => null }));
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
const status = (options: string[]) => field('status', 'Estado', 'picklist', 9, { options });
const PRODUCT = [field('Name', 'Nombre', 'text', 0), field('sku', 'SKU', 'text', 1), field('familyId', 'Categoría', 'lookup', 2), field('priceCents', 'Precio', 'number', 3), field('stock', 'Stock', 'number', 4), field('minStock', 'Stock mínimo', 'number', 5), field('subcategory', 'Tipo', 'text', 6), status(['activo', 'inactivo'])];
const CUSTOMER = [field('Name', 'Nombre', 'text', 0), field('email', 'Correo', 'text', 1), field('phone', 'Teléfono', 'text', 2), field('identificacion', 'Identificación', 'text', 3), status(['activo', 'inactivo'])];
const ORDER = [field('Name', 'Nombre', 'text', 0), field('customerId', 'Cliente', 'lookup', 1), status(['borrador', 'confirmado'])];

const LONG = 'Amoladora angular profesional de 115 mm con maletín y disco reforzado';
const product = (id: string, data: object = {}) => ({
  id, data: { Name: LONG, sku: 'BRV-001', familyId: 'c1', priceCents: 18999900, currency: 'ARS', stock: 30, minStock: 5, subcategory: 'Angular', status: 'activo', ...data },
  createdAt: '2026-12-25T12:00:00Z',
});

beforeEach(() => {
  vi.clearAllMocks();
  lookups.mockResolvedValue({ familyId: [{ value: 'c1', label: 'Pinturas' }], customerId: [{ value: 'k1', label: 'Colores S.R.L.' }] });
  // The table draws cards in a narrow container.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private fn: () => void) {}
    observe(el: Element) {
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: 358 });
      this.fn();
    }
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show(objectKey: string, fields: typeof PRODUCT, row: unknown, query: Record<string, string> = {}) {
  listFields.mockResolvedValue(fields);
  listRecords.mockResolvedValue({ items: [row], total: 1, page: 1, pageSize: 20 });
  const element = await EntityList({
    objectKey, slug: 'x', searchParams: Promise.resolve(query),
    grants: [...readGrants(objectKey, [...fields.map((f) => f.apiName), 'currency']), `${objectKey.toLowerCase()}s:delete`],
  });
  await act(async () => {
    render(withPermissions(element));
  });
  return screen.getByTestId('list-card');
}

describe('a record on a phone', () => {
  it('says name, code and category, price; a normal stock and «Activo» say nothing', async () => {
    const card = await show('Product', PRODUCT, product('p1'));
    expect(within(card).getByRole('link', { name: LONG }).className).not.toContain('truncate');
    expect(within(card).getByTestId('list-card-meta').textContent).toBe('BRV-001 · Pinturas');
    expect(within(card).getByTestId('list-card-figure').textContent).toBe('$ 189.999,00');
    expect(card.textContent).not.toMatch(/Activo|Stock|30|Angular/);
    // Selection and actions stay.
    expect(within(card).getByRole('checkbox')).toBeTruthy();
    expect(within(card).getByRole('button', { name: /Acciones/ })).toBeTruthy();
  });

  it('says the stock and the state only when they say something', async () => {
    const card = await show('Product', PRODUCT, product('p1', { stock: 0, status: 'inactivo' }));
    expect(within(card).getByTestId('list-card-note').textContent).toBe('Sin stockInactivo');
  });

  it('keeps every column the person chose as a labelled line', async () => {
    const card = await show('Product', PRODUCT, product('p1'), { fields: 'sku,priceCents,stock,subcategory' });
    const lines = within(card).getAllByRole('term').map((t) => t.textContent);
    // The code and the price are in the summary already.
    expect(lines).toEqual(['Stock', 'Tipo']);
  });

  it('a customer: phone and e-mail under the name', async () => {
    const card = await show('Customer', CUSTOMER, { id: 'k1', data: { Name: 'Colores', phone: '291 455', email: 'a@b.example.com', identificacion: '30-1', status: 'activo' }, createdAt: '2026-12-25T12:00:00Z' });
    expect(within(card).getByTestId('list-card-meta').textContent).toBe('291 455 · a@b.example.com');
    expect(card.textContent).not.toContain('Activo');
  });

  it('an order: its number, customer and date, total and state', async () => {
    const card = await show('Order', ORDER, { id: 'o1', data: { Name: 'ORD-2026-001', customerId: 'k1', status: 'borrador', createdDay: '2026-12-25', totals: [{ currency: 'ARS', totalCents: 2499999900 }], lineCount: 1 }, createdAt: '2026-12-25T12:00:00Z' });
    expect(within(card).getByRole('link', { name: 'ORD-2026-001' })).toBeTruthy();
    expect(within(card).getByTestId('list-card-meta').textContent).toBe('Colores S.R.L. · 25/12/2026');
    expect(within(card).getByTestId('list-card-figure').textContent).toBe('$ 24.999.999,00');
    expect(within(card).getByTestId('list-card-note').textContent).toBe('Borrador');
    expect(within(card).queryAllByRole('term')).toEqual([]);
  });
});

describe('the card with other columns', () => {
  it('still says the category and the customer', async () => {
    lookups.mockImplementation(async (fields: Array<{ apiName: string }>) =>
      Object.fromEntries(fields.filter((f) => f.apiName === 'familyId').map((f) => [f.apiName, [{ value: 'c1', label: 'Pinturas' }]])),
    );
    const card = await show('Product', PRODUCT, product('p1'), { fields: 'priceCents' });
    expect(within(card).getByTestId('list-card-meta').textContent).toBe('BRV-001 · Pinturas');
  });
});
