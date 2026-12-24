// @vitest-environment jsdom
//
// T23: an order has one currency. The screen anticipates what the server decides: products of another
// currency cannot be chosen and say why, prices show their currency, and a refusal lands on its line
// without losing what was typed. Only HTTP is faked.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import OrderLineItemsEditor from '@/core/modules/orders/components/OrderLineItemsEditor';
import { newOrderLineDraft, type OrderLineDraft } from '@/core/lib/registry/useExcludedFields';
import { ToastProvider } from '@/core/components/ui/Toast';
import OrderItemCreateButton from '../OrderItemCreateButton';
import { PermissionProvider } from '../PermissionProvider';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

const PESOS = 'Este pedido es en pesos. Para vender en dólares, hacé otro pedido.';
const product = (id: string, name: string, priceCents: number, currency: string) => ({
  id,
  data: { Name: name, priceCents, currency, stock: 9 },
});
const PRODUCTS = [
  product('p-ars', 'Yerba', 150000, 'ARS'),
  product('p-ars2', 'Mate', 90000, 'ARS'),
  product('p-usd', 'Termo', 2000, 'USD'),
];

let addReply: () => Response;
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  resetLookupOptionsCache();
  refresh.mockReset();
  addReply = () => json({});
  fetchMock.mockReset().mockImplementation(async (url: string) =>
    url.includes('/actions/add-item') ? addReply() : json({ items: PRODUCTS }),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const option = (name: string) => screen.getByRole('option', { name: new RegExp(name) });
const blocked = (name: string) => option(name).getAttribute('aria-disabled') === 'true';
async function pick(input: HTMLElement, name: string) {
  fireEvent.focus(input);
  await screen.findByRole('option', { name: new RegExp(name) });
  fireEvent.mouseDown(option(name));
}

function Editor({ lineError }: { lineError?: { key: string; message: string } }) {
  const [lines, setLines] = useState<OrderLineDraft[]>([newOrderLineDraft({ key: 'a', productId: lineError ? 'p-ars' : '' })]);
  return <OrderLineItemsEditor lines={lines} onChange={setLines} lineError={lineError} />;
}
const lineBox = (index: number) => within(screen.getByTestId(`order-line-row-${index}`));
// One box adds every product (the approved window): no empty line waits for one.
const adder = () => screen.getByRole('combobox', { name: 'Agregar un producto' });

describe('creating an order', () => {
  it('shows each price with its currency and blocks the other currency once there is a product', async () => {
    renderWithQuery(<Editor />);
    expect(screen.queryByText(PESOS)).toBeNull();
    await pick(adder(), 'Yerba');
    expect(lineBox(0).getAllByText('$ 1.500,00').length).toBe(2);

    fireEvent.focus(adder());
    expect(blocked('Termo')).toBe(true);
    expect(option('Termo').textContent).toContain('US$ 20,00');
    expect(blocked('Mate')).toBe(false);
    expect(screen.getByText(PESOS)).toBeTruthy();
    fireEvent.mouseDown(option('Termo'));
    expect(screen.queryByTestId('order-line-row-1')).toBeNull();
  });

  it('once its only product is taken out another currency can be chosen', async () => {
    renderWithQuery(<Editor />);
    await pick(adder(), 'Yerba');
    fireEvent.click(screen.getByRole('button', { name: 'Sacar Yerba' }));
    await pick(adder(), 'Termo');
    expect(lineBox(0).getAllByText('US$ 20,00').length).toBe(2);
    fireEvent.focus(adder());
    expect(blocked('Yerba')).toBe(true);
    expect(screen.getByText('Este pedido es en dólares. Para vender en pesos, hacé otro pedido.')).toBeTruthy();
  });

  it('shows what the server refused on its line', () => {
    renderWithQuery(<Editor lineError={{ key: 'a', message: 'Otra moneda.' }} />);
    expect(lineBox(0).getByRole('alert').textContent).toBe('Otra moneda.');
  });
});

function openAdd(currencies: string[]) {
  renderWithQuery(
    <ToastProvider>
      <PermissionProvider
        value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: true, profile: 'user', grants: ['orders:edit'] }}
      >
        <OrderItemCreateButton orderId="o1" currencies={currencies} />
      </PermissionProvider>
    </ToastProvider>,
  );
  fireEvent.click(screen.getByTestId('related-list-create'));
  return within(screen.getByRole('dialog'));
}

describe('adding a line to an order', () => {
  it('blocks the other currency and says why', async () => {
    const dialog = openAdd(['ARS']);
    expect(dialog.getByText(PESOS)).toBeTruthy();
    fireEvent.focus(dialog.getByRole('combobox'));
    await screen.findByRole('option', { name: /Termo/ });
    expect(blocked('Termo')).toBe(true);
    await pick(dialog.getByRole('combobox'), 'Mate');
    expect(dialog.getByText('Precio: $ 900,00')).toBeTruthy();
  });

  it('a mixed old order takes no more products', async () => {
    const dialog = openAdd(['ARS', 'USD']);
    fireEvent.focus(dialog.getByRole('combobox'));
    await screen.findByRole('option', { name: /Yerba/ });
    expect(['Yerba', 'Termo'].map(blocked)).toEqual([true, true]);
  });

  it('a refusal of the server lands on the product and keeps what was typed', async () => {
    // The screen did not know the order already had dollars.
    addReply = () => json({ code: 'ORDER_CURRENCY_MISMATCH', message: 'x' }, 409);
    const dialog = openAdd([]);
    await pick(dialog.getByRole('combobox'), 'Yerba');
    fireEvent.change(dialog.getByTestId('quantity-input-order-item-create-qty'), { target: { value: '3' } });
    fireEvent.blur(dialog.getByTestId('quantity-input-order-item-create-qty'));
    fireEvent.click(dialog.getByTestId('order-item-create-submit'));
    expect((await dialog.findByRole('alert')).textContent).toBe(
      'Ese producto está en otra moneda. Un pedido lleva una sola moneda: hacé otro pedido para venderlo.',
    );
    expect((dialog.getByRole('combobox') as HTMLInputElement).value).toBe('Yerba');
    expect((dialog.getByTestId('quantity-input-order-item-create-qty') as HTMLInputElement).value).toBe('3');
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
