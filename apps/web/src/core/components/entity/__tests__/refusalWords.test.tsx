// @vitest-environment jsdom
// modal-no-description: the windows under test set their own
/** What a refusal and a title say, in words (S26): never a path, a key or a wrong gender. */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import { CustomObjectError, type FieldDefinition } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));
const GRANTS = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS.current })),
}));
const toast = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast }),
}));

import EntityFormModal from '../EntityFormModal';
import CreateEntityButton from '../CreateEntityButton';
import OrderItemCreateButton from '../OrderItemCreateButton';
import { PermissionProvider } from '../PermissionProvider';
import { createRecord } from '@/core/lib/customObjectsClient';
import { createdOne, newOne } from '@/core/lib/registry/newWords';

const field = (apiName: string, label: string, over: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName, objectId: 'o', apiName, label, kind: 'text', required: false, isUnique: false,
    defaultValue: null, config: {}, displayOrder: 1, askOnCreate: true, ...over,
  }) as FieldDefinition;

const NEEDS_ADMIN =
  'Este registro necesita un dato que no tenés permiso para completar. Pedile a un administrador que te lo habilite.';
const PRODUCTS = [{ id: 'p1', data: { Name: 'Taladro', priceCents: 100, currency: 'ARS', stock: 9 } }];

const provider = (apiName: string, grants: string[], node: React.ReactNode) => (
  <PermissionProvider
    value={{ apiName, canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants }}
  >
    {node}
  </PermissionProvider>
);

async function open(objectKey: string, fields: FieldDefinition[], grants: string[], label = 'Cliente') {
  GRANTS.current = grants;
  renderWithQuery(
    provider(
      objectKey,
      grants,
      <EntityFormModal
        open
        onClose={() => {}}
        mode="create"
        objectKey={objectKey}
        slug="x"
        fields={fields}
        record={null}
        objectLabels={{ label }}
      />,
    ),
  );
  await tick();
}
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const submit = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('entity-form-submit')); });
  await tick();
};
async function pick(name: string | RegExp, option: string) {
  const box = screen.getByRole('combobox', { name });
  await act(async () => { box.focus(); });
  fireEvent.click(box);
  fireEvent.mouseDown(await screen.findByRole('option', { name: new RegExp(option) }));
}
const all = (resource: string, ...keys: string[]) => [
  ...['read', 'create', 'edit'].map((a) => `${resource}:${a}`),
  ...keys.map((k) => `${resource}.${k}:edit`),
];

beforeEach(() => {
  resetLookupOptionsCache();
  vi.mocked(createRecord).mockReset().mockResolvedValue({ id: 'new' } as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: PRODUCTS }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a refused line of a new order', () => {
  it.each([
    ['PRODUCT_NOT_FOUND', '0/productId', 404, 'Taladro ya no existe. Sacalo del pedido.'],
    ['VALIDATION_ERROR', '0/qty', 400, 'La cantidad es demasiado grande.'],
  ])('says %s on its line, with no path', async (code, path, status, said) => {
    vi.mocked(createRecord).mockRejectedValue(
      new CustomObjectError(status, code, 'x', [{ path, message: 'No se encontró el producto: 0196' }]),
    );
    await open('Order', [field('customerId', 'Cliente', { kind: 'lookup', config: { targetObjectKey: 'Customer' } })], all('orders', 'customerId'), 'Pedido');
    await pick(/Cliente/, 'Taladro');
    await pick('Agregar un producto', 'Taladro');
    await submit();
    const line = screen.getByTestId('order-line-row-0');
    expect(within(line).getByRole('alert').textContent).toBe(said);
    expect(document.body.textContent).not.toMatch(/0\/(productId|qty)|0196/);
  });

  it('says in «Agregar producto» which product is gone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/actions/')
          ? new Response(JSON.stringify({ code: 'PRODUCT_NOT_FOUND' }), { status: 404 })
          : new Response(JSON.stringify({ items: PRODUCTS }), { status: 200 }),
      ),
    );
    renderWithQuery(provider('Order', ['orders:edit'], <OrderItemCreateButton orderId="o1" />));
    fireEvent.click(screen.getByTestId('related-list-create'));
    await pick('Producto', 'Taladro');
    await act(async () => { fireEvent.click(screen.getByTestId('order-item-create-submit')); });
    await tick();
    expect(screen.getByRole('alert').textContent).toBe('Taladro ya no existe.');
  });
});

describe('a required field the person may not fill', () => {
  const FIELDS = [
    field('Name', 'Nombre', { required: true }),
    field('legajo', 'Legajo interno', { required: true }),
  ];

  it('is said before anything is typed, when it can be read', async () => {
    await open('Customer', FIELDS, [...all('customers', 'Name'), 'customers.legajo:read']);
    expect(screen.getByRole('note').textContent).toBe(NEEDS_ADMIN);
    expect(document.body.textContent).not.toContain('legajo');
  });

  it('is never named by its key when the server refuses it', async () => {
    vi.mocked(createRecord).mockRejectedValue(
      new CustomObjectError(403, 'FIELD_PERMISSION', 'x', [{ path: 'legajo', message: 'missing capability to edit legajo' }]),
    );
    // Not readable: the schema does not even say it exists.
    await open('Customer', [FIELDS[0]], all('customers', 'Name'));
    fireEvent.change(screen.getByLabelText(/Nombre/), { target: { value: 'Ana' } });
    await submit();
    expect(screen.getByRole('alert').textContent).toBe(NEEDS_ADMIN);
    expect(document.body.textContent).not.toContain('legajo');
    expect((screen.getByLabelText(/Nombre/) as HTMLInputElement).value).toBe('Ana');
  });
});

describe('the words of a window', () => {
  it.each([
    ['pedido', 'Nuevo pedido', 'Pedido creado'],
    ['categoría', 'Nueva categoría', 'Categoría creada'],
    ['producto', 'Nuevo producto', 'Producto creado'],
    ['cliente', 'Nuevo cliente', 'Cliente creado'],
    ['Sucursal', 'Crear Sucursal', 'Se creó Sucursal'],
    ['Visita técnica', 'Crear Visita técnica', 'Se creó Visita técnica'],
  ])('about «%s» are right for its name', (name, title, done) => {
    expect(newOne(name)).toBe(title);
    expect(createdOne(name)).toBe(done);
  });

  it('describe the window in a sentence that reads well', async () => {
    renderWithQuery(
      provider(
        'Order',
        all('orders', 'notes'),
        <CreateEntityButton objectKey="Order" slug="orders" fields={[field('notes', 'Notas')]} objectLabels={{ label: 'Pedido' }} />,
      ),
    );
    fireEvent.click(screen.getByTestId('create-entity-button'));
    const dialog = screen.getByRole('dialog', { name: 'Nuevo pedido' });
    const said = document.getElementById(dialog.getAttribute('aria-describedby') as string);
    expect(said?.textContent).toBe('Completá los datos y guardá.');
  });
});
