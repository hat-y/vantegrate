// @vitest-environment jsdom
// sellium-records S7-S10: the order record shows its products in «Detalles», edits them in place
// in draft, says what is short and asks before cancelling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import EntityDetailView from '@/core/components/entity/EntityDetailView';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/components/entity/InlineEdit.actions', () => ({ inlinePatchRecordAction: vi.fn() }));

const fetchMock = vi.fn();
beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => window.history.replaceState(null, '', '/'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LONG = 'Taladro percutor inalámbrico de 750 watts con maletín, dos baterías y cargador rápido';
const GRANTS = ['orders:read', 'orders:edit', 'orders.status:read', 'orders.notes:read'];

interface Line {
  id: string;
  productId: string;
  productName?: string;
  productSku?: string;
  productDeleted?: boolean;
  available?: number;
  qty: number;
  unitPriceCents: number;
  currency: string;
}

const line = (id: string, over: Partial<Line> = {}): Line => ({
  id,
  productId: `p-${id}`,
  productName: `Producto ${id}`,
  productSku: `SKU-${id}`,
  available: 20,
  qty: 2,
  unitPriceCents: 1500,
  currency: 'ARS',
  ...over,
});

const totalsOf = (lines: Line[]) =>
  [...new Set(lines.map((l) => l.currency))].map((currency) => ({
    currency,
    totalCents: lines.filter((l) => l.currency === currency).reduce((a, l) => a + l.qty * l.unitPriceCents, 0),
  }));

/** What the server says a person with every step grant may run. */
const STEPS: Record<string, string[]> = {
  borrador: ['confirm', 'cancel'],
  confirmado: ['ship', 'cancel'],
  enviado: ['deliver'],
};

function record(status: string, lines: Line[], extra: Record<string, unknown> = {}): RecordEnvelope {
  const totals = totalsOf(lines);
  return {
    id: 'o1',
    objectId: 'obj-order',
    data: {
      Name: 'ORD-2026-006',
      orderNumber: 'ORD-2026-006',
      status,
      items: lines,
      totals,
      totalCents: totals.length > 1 ? null : (totals[0]?.totalCents ?? 0),
      currency: totals.length === 1 ? totals[0].currency : null,
      steps: STEPS[status] ?? [],
      ...extra,
    },
    createdAt: '2026-12-22T13:56:00.000Z',
    updatedAt: '2026-12-22T13:56:00.000Z',
    deletedAt: null,
    createdBy: 'u1',
    lastModifiedBy: 'u1',
  };
}

/** What the server answers to an action on the lines. */
function order(lines: Line[], extra: Record<string, unknown> = {}, status = 'borrador') {
  const base = record(status, lines);
  const { items: _items, totals, totalCents, currency, steps, ...data } = base.data;
  return new Response(
    JSON.stringify({
      ...base,
      data,
      ownerId: 'u1',
      items: lines.map((l) => ({ ...l, lineTotalCents: l.qty * l.unitPriceCents })),
      totals,
      totalCents,
      currency,
      steps,
      ...extra,
    }),
    { status: 200 },
  );
}

const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ code, message: 'x' }), { status });

const field = (apiName: string, label: string, kind: FieldDefinition['kind'], config: unknown = null) =>
  ({
    id: apiName,
    objectId: 'obj-order',
    apiName,
    label,
    kind,
    required: false,
    isUnique: false,
    defaultValue: null,
    config,
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '',
    updatedAt: '',
  }) as FieldDefinition;

const FIELDS = [
  field('status', 'Estado', 'picklist', { options: ['borrador', 'confirmado', 'enviado', 'entregado', 'cancelado'] }),
  field('notes', 'Notas', 'text', { maxLength: 1000 }),
];

function show(rec: RecordEnvelope, grants: string[] = GRANTS) {
  return renderWithQuery(
    <PermissionProvider
      value={{
        apiName: 'Order',
        canRead: true,
        canCreate: false,
        canEdit: grants.includes('orders:edit'),
        canDelete: false,
        profile: 'user',
        grants,
      }}
    >
      <ToastProvider>
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="o1"
          record={rec}
          fields={FIELDS}
          lookupOptions={{ productId: [{ value: 'p-c', label: 'Producto c', stock: 20 } as never] }}
        />
      </ToastProvider>
    </PermissionProvider>,
  );
}

const products = () => within(screen.getByRole('region', { name: 'Productos' }));
const qtyOf = (name: string) => screen.getByRole('textbox', { name: `Cantidad de ${name}` }) as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) => {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};
const confirm = () => screen.getByRole('button', { name: 'Confirmar' }) as HTMLButtonElement;
const keys = () => screen.getByTestId('record-keys').textContent;
const sent = () => fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body as string)]);

describe('S7: the products of an order', () => {
  it('are in «Detalles» with link, SKU, price, quantity, available, subtotal and total', () => {
    show(record('confirmado', [line('a'), line('b', { qty: 3 })]));
    const table = products();
    expect(table.getByRole('link', { name: 'Producto a' }).getAttribute('href')).toBe('/sellium/products/p-a');
    expect(table.getByText('SKU-a')).toBeTruthy();
    for (const head of ['Producto', 'Precio', 'Cantidad', 'Hay', 'Subtotal']) {
      expect(table.getByRole('columnheader', { name: head })).toBeTruthy();
    }
    expect(table.getAllByText('$ 15,00')).toHaveLength(2);
    expect(table.getByText('$ 45,00')).toBeTruthy();
    expect(table.getByRole('group', { name: 'Total del pedido' }).textContent).toContain('$ 75,00');
  });

  it('never says the record has no data, with or without lines', () => {
    show(record('borrador', []));
    expect(screen.queryByText(/todavía no tiene datos/i)).toBeNull();
    expect(screen.queryByText(/solo tiene nombre y estado/i)).toBeNull();
    expect(products().getByText('Este pedido no tiene productos.')).toBeTruthy();
    expect(confirm().disabled).toBe(true);
  });

  it('show one total per currency in an old mixed order', () => {
    show(record('borrador', [line('a'), line('b', { currency: 'USD' })]));
    const total = products().getByRole('group', { name: 'Total del pedido' }).textContent;
    expect(total).toContain('$ 30,00');
    expect(total).toContain('US$ 30,00');
  });

  it('name a deleted product without linking it', () => {
    show(record('borrador', [line('a', { productDeleted: true })]));
    expect(products().queryByRole('link', { name: 'Producto a' })).toBeNull();
    expect(products().getByText('Producto a')).toBeTruthy();
    expect(products().getByText('Eliminado')).toBeTruthy();
  });

  it('say the product is not available when its name is not readable, and have no Hay column', () => {
    const { productName: _n, productSku: _s, available: _a, ...bare } = line('a');
    show(record('borrador', [bare], { stockShort: true }));
    expect(products().getByText('No disponible')).toBeTruthy();
    expect(products().queryByRole('columnheader', { name: 'Hay' })).toBeNull();
    const notice = screen.getByRole('region', { name: 'Falta stock para confirmar' });
    expect(notice.textContent).toContain('Algún producto no tiene stock suficiente.');
    expect(notice.textContent).not.toMatch(/\d/);
  });

  it('on a phone are cards that keep a long name whole', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    show(record('borrador', [line('a', { productName: LONG, qty: 1, available: 0 }), line('b')], { stockShort: true }));
    const cards = within(products().getByRole('list', { name: 'Productos' })).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const name = within(cards[0]).getByRole('link', { name: LONG });
    expect(name.className).toContain('break-words');
    expect(name.className).not.toContain('truncate');
    expect(cards[0].textContent).toContain('Hay 0');
    expect(within(cards[0]).getByRole('textbox', { name: `Cantidad de ${LONG}` })).toBeTruthy();
    expect(within(cards[0]).getByRole('button', { name: `Quitar ${LONG}` })).toBeTruthy();
  });
});

describe('S8: editing in draft', () => {
  it('changes a quantity and updates the page from the answer, without reloading', async () => {
    fetchMock.mockResolvedValue(order([line('a', { qty: 5 })]));
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), '5');
    await waitFor(() => expect(keys()).toContain('$ 75,00'));
    expect(sent()).toEqual([['/api/orders/o1/actions/set-qty', { itemId: 'a', qty: 5 }]]);
    expect(qtyOf('Producto a').value).toBe('5');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('puts the quantity back and says why when the server refuses', async () => {
    fetchMock.mockResolvedValue(problem(404, 'ORDER_ITEM_NOT_FOUND'));
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), '9');
    await waitFor(() => expect(products().getByRole('alert').textContent).toContain('otra persona la quitó'));
    expect(qtyOf('Producto a').value).toBe('2');
    expect(keys()).toContain('$ 30,00');
  });

  it('puts it back and says why when the request never arrives or the order left draft', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(problem(409, 'INVALID_STATE_TRANSITION'));
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), '3');
    await waitFor(() => expect(products().getByRole('alert').textContent).toContain('No se pudo cambiar la cantidad'));
    expect(qtyOf('Producto a').value).toBe('2');
    type(qtyOf('Producto a'), '3');
    await waitFor(() => expect(products().getByRole('alert').textContent).toContain('ya no está en borrador'));
    expect(qtyOf('Producto a').value).toBe('2');
  });

  it('sends again a quantity it sent before, once someone else changed the line', async () => {
    fetchMock
      .mockResolvedValueOnce(order([line('a', { qty: 5 }), line('b')]))
      // Removing the other line answers with what a second person left in this one.
      .mockResolvedValueOnce(order([line('a', { qty: 7 })]))
      .mockResolvedValueOnce(order([line('a', { qty: 5 })]));
    show(record('borrador', [line('a'), line('b')]));
    type(qtyOf('Producto a'), '5');
    await waitFor(() => expect(keys()).toContain('$ 105,00'));
    fireEvent.click(products().getByRole('button', { name: 'Quitar Producto b' }));
    await waitFor(() => expect(qtyOf('Producto a').value).toBe('7'));
    type(qtyOf('Producto a'), '5');
    await waitFor(() => expect(qtyOf('Producto a').value).toBe('5'));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent()[2]).toEqual(['/api/orders/o1/actions/set-qty', { itemId: 'a', qty: 5 }]);
  });

  it.each(['0', ''])('does not send the quantity «%s»', async (value) => {
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), value);
    expect(products().getByRole('alert').textContent).toContain('La cantidad va de 1 en adelante.');
    expect(qtyOf('Producto a').value).toBe('2');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cannot be confirmed while a change is being saved', async () => {
    let answer: (res: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((done) => (answer = done)));
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), '4');
    await waitFor(() => expect(confirm().disabled).toBe(true));
    answer(order([line('a', { qty: 4 })]));
    await waitFor(() => expect(confirm().disabled).toBe(false));
  });

  it('says why the only line cannot be removed', () => {
    show(record('borrador', [line('a')]));
    expect(products().queryByRole('button', { name: /Quitar/ })).toBeNull();
    expect(
      products().getByText(
        'Un pedido lleva al menos un producto: para quitar este, agregá otro primero o cancelá el pedido.',
      ),
    ).toBeTruthy();
    cleanup();
    show(record('confirmado', [line('a')]));
    expect(products().queryByText(/al menos un producto/)).toBeNull();
  });

  it('removes a line, and never the last one', async () => {
    fetchMock.mockResolvedValue(order([line('b')]));
    show(record('borrador', [line('a'), line('b')]));
    fireEvent.click(products().getByRole('button', { name: 'Quitar Producto a' }));
    await waitFor(() => expect(products().queryByRole('link', { name: 'Producto a' })).toBeNull());
    expect(sent()).toEqual([['/api/orders/o1/actions/remove-item', { itemId: 'a' }]]);
    expect(products().queryByRole('button', { name: 'Quitar Producto b' })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('adds a product and shows it from the answer', async () => {
    fetchMock.mockResolvedValue(order([line('a'), line('c')]));
    show(record('borrador', [line('a')]));
    fireEvent.click(products().getByRole('button', { name: 'Agregar producto a este pedido' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Agregar producto' }));
    fireEvent.focus(dialog.getByRole('combobox'));
    fireEvent.mouseDown(screen.getByRole('option', { name: /Producto c/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar' }));
    await waitFor(() => expect(products().getByRole('link', { name: 'Producto c' })).toBeTruthy());
    expect(refresh).not.toHaveBeenCalled();
    // The products are not repeated in «Relacionados».
    expect(screen.getByRole('tab', { name: /Relacionados/ }).textContent).not.toMatch(/\d/);
  });

  it.each(['confirmado', 'enviado', 'entregado', 'cancelado'])('is read only in %s', (status) => {
    show(record(status, [line('a'), line('b')]));
    expect(products().queryByRole('textbox')).toBeNull();
    expect(products().queryByRole('button', { name: /Quitar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Agregar producto a este pedido', hidden: true })).toBeNull();
  });

  it('is read only without orders:edit', () => {
    show(record('borrador', [line('a'), line('b')]), GRANTS.filter((g) => g !== 'orders:edit'));
    expect(products().queryByRole('textbox')).toBeNull();
    expect(products().queryByRole('button', { name: /Quitar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Agregar producto a este pedido', hidden: true })).toBeNull();
  });
});

describe('S9: not enough stock', () => {
  it('is not said to who can neither confirm nor change the lines', () => {
    const readOnly = GRANTS.filter((g) => g !== 'orders:edit');
    show(record('borrador', [line('a', { available: 0 })], { stockShort: true, steps: [] }), readOnly);
    expect(screen.queryByRole('region', { name: 'Falta stock para confirmar' })).toBeNull();
    expect(screen.queryByTestId('order-status-actions')).toBeNull();
  });

  it('says which product, how many were asked and how many there are, and why «Confirmar» is off', () => {
    show(record('borrador', [line('a', { available: 0, qty: 1 }), line('b')], { stockShort: true }));
    const notice = screen.getByRole('region', { name: 'Falta stock para confirmar' });
    expect(notice.textContent).toContain('Producto a: pediste 1 y hay 0.');
    expect(notice.textContent).not.toContain('Producto b');
    expect(confirm().disabled).toBe(true);
    const why = document.getElementById(confirm().getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe('No se puede confirmar: falta stock.');
    // Said to a screen reader only: the notice below already says it on the screen.
    expect(why?.className).toBe('sr-only');
  });

  it('adds up the lines of one product', () => {
    const twice = { productId: 'p1', productName: 'Casco', available: 5, qty: 3 };
    show(record('borrador', [line('a', twice), line('b', twice)], { stockShort: true }));
    const notice = screen.getByRole('region', { name: 'Falta stock para confirmar' });
    expect(notice.textContent).toContain('Casco: pediste 6 y hay 5.');
  });

  it('goes away once the quantity fits', async () => {
    fetchMock.mockResolvedValue(order([line('a', { available: 1, qty: 1 })]));
    show(record('borrador', [line('a', { available: 1, qty: 2 })], { stockShort: true }));
    type(qtyOf('Producto a'), '1');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Falta stock para confirmar' })).toBeNull());
    expect(confirm().disabled).toBe(false);
  });
});

describe('S10: «Cancelar pedido»', () => {
  const two = [line('a'), line('b', { qty: 3 })];
  /** The order as the server holds it now, whatever the page shows. */
  const serverHas = (status: string, lines: Line[] = two) =>
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/actions/') ? new Response('{}', { status: 200 }) : order(lines, {}, status),
    );
  const ask = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar pedido' }));
    return screen.getByRole('dialog', { name: '¿Cancelar ORD-2026-006?' });
  };
  const cancel = (dialog: HTMLElement) =>
    within(dialog).queryByRole('button', { name: 'Cancelar pedido' }) as HTMLButtonElement | null;
  const posted = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/actions/'));

  it.each([
    ['borrador', 2, 'Todavía no descontó stock, así que no hay nada para devolver.'],
    ['confirmado', 2, 'Vuelven al stock las 5 unidades descontadas.'],
    ['confirmado', 1, 'Vuelve al stock la unidad descontada.'],
  ])('asks first in %s and says what goes back (%i lines)', async (status, many, text) => {
    const lines = many === 2 ? two : [line('a', { qty: 1 })];
    serverHas(status, lines);
    show(record(status, lines));
    const dialog = ask();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(dialog.textContent).toContain('Un pedido cancelado no se puede reabrir.');
    await waitFor(() => expect(dialog.textContent).toContain(text));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/objects/Order/records/o1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posted()).toEqual([]);
    const again = ask();
    await waitFor(() => expect(cancel(again)?.disabled).toBe(false));
    fireEvent.click(cancel(again)!);
    await waitFor(() => expect(posted()).toEqual([['/api/orders/o1/actions/cancel', { method: 'POST' }]]));
  });

  it('says what is true now when the page is stale, and the page follows on closing', async () => {
    serverHas('confirmado');
    show(record('borrador', two));
    const dialog = ask();
    expect(cancel(dialog)?.disabled).toBe(true);
    expect(dialog.textContent).not.toContain('no hay nada para devolver');
    await waitFor(() => expect(dialog.textContent).toContain('Vuelven al stock las 5 unidades descontadas.'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    await waitFor(() => expect(products().queryByRole('textbox')).toBeNull());
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ['enviado', 'Este pedido ya está enviado y no se puede cancelar.'],
    ['entregado', 'Este pedido ya está entregado y no se puede cancelar.'],
    ['cancelado', 'Este pedido ya está cancelado.'],
  ])('says it can no longer be cancelled when it is %s', async (status, text) => {
    serverHas(status);
    show(record('borrador', two));
    const dialog = ask();
    await waitFor(() => expect(dialog.textContent).toContain(text));
    expect(cancel(dialog)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancelar pedido' })).toBeNull());
    expect(posted()).toEqual([]);
  });

  it('does not offer to cancel while it cannot read the order, and tries again', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    show(record('borrador', two));
    const dialog = ask();
    await waitFor(() => expect(dialog.textContent).toContain('No se pudo revisar el pedido.'));
    expect(cancel(dialog)?.disabled).toBe(true);
    serverHas('borrador');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(cancel(dialog)?.disabled).toBe(false));
  });

  it.each(['enviado', 'entregado', 'cancelado'])('is not offered in %s', (status) => {
    show(record(status, [line('a')]), [...GRANTS, 'orders:modify_all']);
    expect(screen.queryByRole('button', { name: 'Cancelar pedido' })).toBeNull();
  });
});

describe('S21/S23: the products as a table of their own', () => {
  const names = () =>
    products()
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getByRole('link').textContent);
  const lines = [
    line('a', { productName: 'Ñandú', qty: 10, unitPriceCents: 500 }),
    line('b', { productName: 'ábaco', qty: 2, unitPriceCents: 9000 }),
    line('c', { productName: 'Nudo', qty: 3, unitPriceCents: 100 }),
  ];

  it('is its own card with title and count, outside the card of the fields', () => {
    show(record('borrador', lines));
    const section = screen.getByRole('region', { name: 'Productos' });
    expect(section.hasAttribute('data-record-section')).toBe(true);
    expect(section.textContent).toContain('(3)');
    expect(section.parentElement?.closest('.rounded-xl')).toBeNull();
    expect(screen.getByTestId('entity-detail-content').contains(section)).toBe(false);
  });

  it.each([
    ['Producto', ['ábaco', 'Nudo', 'Ñandú'], ['Ñandú', 'Nudo', 'ábaco']],
    ['Cantidad', ['ábaco', 'Nudo', 'Ñandú'], ['Ñandú', 'Nudo', 'ábaco']],
    ['Subtotal', ['Nudo', 'Ñandú', 'ábaco'], ['ábaco', 'Ñandú', 'Nudo']],
  ])('orders by «%s»: ascending, descending and back to the order of the order', (head, up, down) => {
    show(record('confirmado', lines));
    const header = () => products().getByRole('columnheader', { name: head });
    const press = () => {
      const button = within(header()).getByRole('button');
      button.focus();
      fireEvent.click(button);
      expect(document.activeElement).toBe(button);
    };
    press();
    expect(names()).toEqual(up);
    expect(header().getAttribute('aria-sort')).toBe('ascending');
    press();
    expect(names()).toEqual(down);
    expect(header().getAttribute('aria-sort')).toBe('descending');
    press();
    expect(names()).toEqual(['Ñandú', 'ábaco', 'Nudo']);
    expect(header().getAttribute('aria-sort')).toBe('none');
  });
});

describe('the company is busy (503 BUSY)', () => {
  const BUSY = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';
  const busy = () => new Response(JSON.stringify({ code: 'BUSY', message: BUSY }), { status: 503 });

  it('keeps the quantity written and sends it again', async () => {
    fetchMock.mockResolvedValueOnce(busy()).mockResolvedValueOnce(order([line('a', { qty: 9 })]));
    show(record('borrador', [line('a')]));
    type(qtyOf('Producto a'), '9');
    await waitFor(() => expect(products().getByRole('alert').textContent).toContain(BUSY));
    expect(qtyOf('Producto a').value).toBe('9');
    fireEvent.click(products().getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(keys()).toContain('$ 135,00'));
    expect(sent()[1]).toEqual(sent()[0]);
    expect(products().queryByRole('alert')).toBeNull();
  });

  it('each line keeps its own notice until it is saved or goes back to the stored quantity', async () => {
    const two = [line('a'), line('b')];
    fetchMock
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(order([line('a'), line('b', { qty: 7 })]));
    show(record('borrador', two));
    type(qtyOf('Producto a'), '9');
    type(qtyOf('Producto b'), '7');
    const notices = () => products().queryAllByRole('listitem').map((i) => i.textContent);
    await waitFor(() => expect(notices()).toHaveLength(2));
    expect(notices()[0]).toContain('Producto a: escribiste 9 y quedó guardado 2.');
    expect(products().getByRole('alert').textContent).toContain('Si confirmás ahora, el pedido queda con lo guardado.');
    // The other line is saved: this one still says it, and keeps what was written.
    fireEvent.click(within(products().getAllByRole('listitem')[1]!).getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()[0]).toContain('Producto a');
    expect(qtyOf('Producto a').value).toBe('9');
    // Back to the stored value: nothing is left unsaved, and nothing is sent.
    type(qtyOf('Producto a'), '2');
    expect(products().queryByRole('alert')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the product chosen when adding it, and says nothing is unknown', async () => {
    fetchMock.mockResolvedValueOnce(busy()).mockResolvedValueOnce(order([line('a'), line('c')]));
    show(record('borrador', [line('a')]));
    fireEvent.click(products().getByRole('button', { name: 'Agregar producto a este pedido' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Agregar producto' }));
    fireEvent.focus(dialog.getByRole('combobox'));
    fireEvent.mouseDown(screen.getByRole('option', { name: /Producto c/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar' }));
    await waitFor(() => expect(dialog.getByRole('alert').textContent).toBe(BUSY));
    fireEvent.click(dialog.getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(products().getByRole('link', { name: 'Producto c' })).toBeTruthy());
    expect(sent()[1]).toEqual(sent()[0]);
  });
});
