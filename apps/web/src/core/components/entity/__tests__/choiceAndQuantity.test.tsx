// @vitest-environment jsdom
// modal-no-description: the window under test sets its own
/** A search with nothing chosen and a quantity that is not whole (S25c): said, never dropped nor converted. */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, createEvent, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import type { FieldDefinition } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(async () => ({ id: 'new' })),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));
const GRANTS = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS.current })),
}));
vi.mock('@/core/modules/stock/actions', () => ({
  adjustStockAction: vi.fn(),
  stockMovementsAction: vi.fn(),
}));
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));

import EntityFormModal from '../EntityFormModal';
import OrderItemCreateButton from '../OrderItemCreateButton';
import { PermissionProvider } from '../PermissionProvider';
import { QuantityInput } from '@/core/components/forms/QuantityInput';
import AdjustStock from '@/core/modules/stock/components/AdjustStock';
import { createRecord } from '@/core/lib/customObjectsClient';
import { adjustStockAction } from '@/core/modules/stock/actions';

const WHOLE = 'La cantidad va en unidades enteras.';
const CHOOSE = 'Elegí una opción de la lista o borrá lo escrito.';

const field = (apiName: string, label: string, over: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    displayOrder: 1,
    askOnCreate: true,
    ...over,
  }) as FieldDefinition;

const PRODUCTS = [
  { id: 'p1', data: { Name: 'Taladro', priceCents: 100, currency: 'ARS', stock: 50 } },
  { id: 'p2', data: { Name: 'Tenaza', priceCents: 100, currency: 'ARS', stock: 50 } },
  { id: 'p3', data: { Name: 'Lijadora', priceCents: 100, currency: 'ARS', stock: 50 } },
];

function open(objectKey: string, resource: string, fields: FieldDefinition[]) {
  GRANTS.current = [
    ...['read', 'create', 'edit'].map((a) => `${resource}:${a}`),
    ...fields.map((f) => `${resource}.${f.apiName}:edit`),
  ];
  return renderWithQuery(
    <PermissionProvider
      value={{ apiName: objectKey, canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: GRANTS.current }}
    >
      <EntityFormModal
        open
        onClose={() => {}}
        mode="create"
        objectKey={objectKey}
        slug="x"
        fields={fields}
        record={null}
        objectLabels={{ label: 'Registro' }}
      />
    </PermissionProvider>,
  );
}

const lookup = () =>
  open('Customer', 'customers', [
    field('productId', 'Producto', { kind: 'lookup', config: { targetObjectKey: 'Item' }, displayOrder: 1 }),
    field('notes', 'Notas', { displayOrder: 2 }),
  ]);
const box = () => screen.getByRole('combobox', { name: 'Producto' }) as HTMLInputElement;
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const press = async (element: Element, key: string, over: object = {}) => {
  const event = createEvent.keyDown(element, { key, ...over });
  await act(async () => { fireEvent(element, event); });
  await tick();
  return event;
};
/** The person comes back to the search and leaves it again. */
const typeInto = async (element: HTMLInputElement, text: string) => {
  await act(async () => { element.focus(); });
  await screen.findByRole('listbox').catch(() => null);
  fireEvent.change(element, { target: { value: text } });
};
const submit = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('entity-form-submit')); });
  await tick();
};

beforeEach(() => {
  resetLookupOptionsCache();
  vi.mocked(createRecord).mockClear();
  vi.mocked(adjustStockAction).mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: PRODUCTS }), { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a search with nothing chosen', () => {
  it.each([['nothing was typed', null], ['what was typed was erased', '']])(
    'Enter goes on to the next field when %s',
    async (_, text) => {
      lookup();
      await tick();
      await act(async () => { box().focus(); });
      fireEvent.click(box());
      await screen.findByRole('listbox');
      if (text !== null) {
        fireEvent.change(box(), { target: { value: 'ta' } });
        fireEvent.change(box(), { target: { value: text } });
      }
      await press(box(), 'Enter');
      expect(document.activeElement).toBe(screen.getByLabelText('Notas'));
      expect(box().value).toBe('');
    },
  );

  it('Enter with a text that matches nothing keeps the person there and says it', async () => {
    lookup();
    await tick();
    await typeInto(box(), 'zzz');
    await press(box(), 'Enter');
    expect(document.activeElement).toBe(box());
    expect(box().value).toBe('zzz');
    expect(screen.getByRole('alert').textContent).toBe(CHOOSE);
  });

  it('keeps the text on leaving and does not save over it', async () => {
    lookup();
    await tick();
    await typeInto(box(), 'ta');
    await act(async () => { screen.getByLabelText('Notas').focus(); });
    expect(box().value).toBe('ta');
    expect(screen.getByRole('alert').textContent).toBe(CHOOSE);
    await submit();
    expect(createRecord).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box());
  });

  it('Ctrl+Enter picks the only match and shows it, and saves it the next time', async () => {
    lookup();
    await tick();
    await typeInto(box(), 'lij');
    await press(box(), 'Enter', { ctrlKey: true });
    expect(box().value).toBe('Lijadora');
    expect(createRecord).not.toHaveBeenCalled();
    await press(box(), 'Enter', { ctrlKey: true });
    expect(createRecord).toHaveBeenCalledWith({ apiName: 'Customer', data: expect.objectContaining({ productId: 'p3' }) });
  });

  it('Ctrl+Enter with several matches chooses none and saves nothing', async () => {
    lookup();
    await tick();
    await typeInto(box(), 't');
    await press(box(), 'Enter', { metaKey: true });
    expect(box().value).toBe('t');
    expect(createRecord).not.toHaveBeenCalled();
    expect(screen.getByText(CHOOSE)).toBeTruthy();
  });
});

const order = () =>
  open('Order', 'orders', [field('customerId', 'Cliente', { kind: 'lookup', config: { targetObjectKey: 'Customer' } })]);
async function orderWithLine() {
  order();
  await tick();
  await typeInto(screen.getByRole('combobox', { name: /Cliente/ }) as HTMLInputElement, 'Taladro');
  await press(screen.getByRole('combobox', { name: /Cliente/ }), 'Enter');
  const adder = screen.getByRole('combobox', { name: 'Agregar un producto' }) as HTMLInputElement;
  await typeInto(adder, 'Lij');
  await press(adder, 'Enter');
  return screen.getByRole('textbox', { name: 'Cantidad de Lijadora' }) as HTMLInputElement;
}

describe('a quantity that is not a whole number', () => {
  it.each([
    ['2.5', WHOLE],
    ['2,5', WHOLE],
    ['-3', WHOLE],
    ['0', 'La cantidad va de 1 en adelante.'],
    ['99999999999', 'La cantidad es demasiado grande.'],
  ])('«%s» in a line of a new order is kept as typed and refused', async (typed, said) => {
    const qty = await orderWithLine();
    fireEvent.change(qty, { target: { value: typed } });
    fireEvent.blur(qty);
    expect(qty.value).toBe(typed);
    expect(screen.getByRole('alert').textContent).toBe(said);
    await submit();
    expect(createRecord).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(qty);
  });

  it('a whole number is sent', async () => {
    const qty = await orderWithLine();
    fireEvent.change(qty, { target: { value: '3' } });
    await submit();
    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'Order',
      data: { customerId: 'p1', items: JSON.stringify([{ productId: 'p3', qty: 3 }]) },
    });
  });

  it.each(['2.5', '2,5', '-3'])('«%s» in the record page is not sent nor changed', (typed) => {
    const commit = vi.fn();
    renderWithQuery(<QuantityInput id="q" label="Cantidad" value={1} onCommit={commit} />);
    const qty = screen.getByRole('textbox', { name: 'Cantidad' }) as HTMLInputElement;
    fireEvent.focus(qty);
    fireEvent.change(qty, { target: { value: typed } });
    fireEvent.blur(qty);
    expect(commit).not.toHaveBeenCalled();
    expect(qty.value).toBe(typed);
    expect(screen.getByRole('alert').textContent).toBe(WHOLE);
  });

  async function addProduct(typed: string) {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!url.includes('/actions/')) return new Response(JSON.stringify({ items: PRODUCTS }), { status: 200 });
        bodies.push(JSON.parse(String(init?.body)));
        return new Response('{}', { status: 200 });
      }),
    );
    renderWithQuery(
      <PermissionProvider
        value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: ['orders:edit'] }}
      >
        <OrderItemCreateButton orderId="o1" />
      </PermissionProvider>,
    );
    fireEvent.click(screen.getByTestId('related-list-create'));
    await tick();
    const dialog = screen.getByRole('dialog', { name: 'Agregar producto' });
    const product = within(dialog).getByRole('combobox', { name: 'Producto' }) as HTMLInputElement;
    await typeInto(product, 'Lij');
    await press(product, 'Enter');
    const qty = within(dialog).getByRole('textbox', { name: 'Cantidad' }) as HTMLInputElement;
    await act(async () => { qty.focus(); });
    fireEvent.change(qty, { target: { value: typed } });
    return { bodies, qty, dialog };
  }

  it('«2.5» in «Agregar producto» adds nothing', async () => {
    const { bodies, qty, dialog } = await addProduct('2.5');
    await act(async () => { fireEvent.click(within(dialog).getByTestId('order-item-create-submit')); });
    await tick();
    expect(bodies).toEqual([]);
    expect(qty.value).toBe('2.5');
    expect(within(dialog).getByText(WHOLE)).toBeTruthy();
  });

  it('Ctrl+Enter in «Agregar producto» adds what is typed', async () => {
    const { bodies, qty } = await addProduct('4');
    await press(qty, 'Enter', { ctrlKey: true });
    expect(bodies).toEqual([{ productId: 'p3', qty: 4 }]);
  });

  it.each(['2.5', '2,5', '-3'])('«%s» in «Ajustar stock» is refused in words', async (typed) => {
    renderWithQuery(
      <PermissionProvider
        value={{ apiName: 'Product', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: ['products:edit', 'products.stock:edit', 'tool.sellium-stock-adjust:execute'] }}
      >
        <AdjustStock recordId="p1" stock={5} />
      </PermissionProvider>,
    );
    fireEvent.click(screen.getByTestId('adjust-stock'));
    await tick();
    const qty = screen.getByLabelText('Cantidad') as HTMLInputElement;
    fireEvent.change(qty, { target: { value: typed } });
    expect(qty.value).toBe(typed);
    expect(screen.getByText(WHOLE)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Guardar ajuste' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
