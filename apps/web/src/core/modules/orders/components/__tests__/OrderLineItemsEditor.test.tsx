// @vitest-environment jsdom
/** The products of a new order, in its window (sellium-records S25, approved mockup). */

import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import { newOrderLineDraft, type OrderLineDraft } from '@/core/lib/registry/useExcludedFields';
import OrderLineItemsEditor from '../OrderLineItemsEditor';

const product = (id: string, data: Record<string, unknown>) => ({ id, data });
const PRODUCTS = [
  product('p1', { Name: 'Taladro', sku: 'BRV-001', priceCents: 8450000, currency: 'ARS', stock: 12 }),
  product('p2', { Name: 'Lijadora', sku: 'BRV-007', priceCents: 9990000, currency: 'ARS', stock: 1 }),
  product('p3', { Name: 'Sin datos' }),
];

beforeEach(() => {
  resetLookupOptionsCache();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ items: PRODUCTS }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let lines: OrderLineDraft[] = [];
function Editor() {
  const [state, setState] = useState<OrderLineDraft[]>([newOrderLineDraft()]);
  // eslint-disable-next-line react-hooks/globals -- the test reads what the window would send
  lines = state;
  return <OrderLineItemsEditor lines={state} onChange={setState} />;
}

const adder = () => screen.getByRole('combobox', { name: 'Agregar un producto' });
async function add(name: string) {
  fireEvent.focus(adder());
  fireEvent.mouseDown(await screen.findByRole('option', { name: new RegExp(name) }));
}
const row = (index: number) => screen.getByTestId(`order-line-row-${index}`);
const total = () => screen.getByTestId('order-lines-total').textContent;
const sent = () =>
  JSON.parse((document.querySelector('input[name="items"]') as HTMLInputElement).value);

describe('the products of a new order', () => {
  it('has no line until a product is chosen, and adds one by searching', async () => {
    renderWithQuery(<Editor />);
    expect(screen.queryByTestId('order-line-row-0')).toBeNull();
    expect(screen.queryByTestId('order-lines-total')).toBeNull();
    await add('Taladro');
    expect(within(row(0)).getByText('Taladro')).toBeTruthy();
    expect(row(0).textContent).toContain('BRV-001 · Hay 12');
    expect(row(0).textContent).toContain('$ 84.500,00');
    expect((adder() as HTMLInputElement).value).toBe('');
    expect(sent()).toEqual([{ productId: 'p1', qty: 1 }]);
  });

  it('changes the quantity, says the subtotal and the total, and removes a line', async () => {
    renderWithQuery(<Editor />);
    await add('Taladro');
    fireEvent.click(screen.getByRole('button', { name: 'Agregar uno de Taladro' }));
    await add('Lijadora');
    expect(total()).toBe('$ 268.900,00');
    fireEvent.change(screen.getByRole('textbox', { name: 'Cantidad de Lijadora' }), { target: { value: '3' } });
    // A shortage is said, not blocked.
    expect(row(1).textContent).toContain('Hay 1, faltan 2');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar uno de Lijadora' }));
    expect(sent()).toEqual([
      { productId: 'p1', qty: 2 },
      { productId: 'p2', qty: 2 },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar Taladro' }));
    expect(sent()).toEqual([{ productId: 'p2', qty: 2 }]);
    fireEvent.click(screen.getByRole('button', { name: 'Sacar Lijadora' }));
    expect(lines).toEqual([]);
  });

  it('choosing a product again adds one more of it', async () => {
    renderWithQuery(<Editor />);
    await add('Taladro');
    await add('Taladro');
    expect(sent()).toEqual([{ productId: 'p1', qty: 2 }]);
  });

  it('says no price, stock nor total that the person may not read', async () => {
    renderWithQuery(<Editor />);
    await add('Sin datos');
    expect(row(0).textContent).not.toMatch(/Hay|\$/);
    expect(screen.queryByTestId('order-lines-total')).toBeNull();
  });

  it('an emptied quantity goes back to one', async () => {
    renderWithQuery(<Editor />);
    await add('Taladro');
    const quantity = screen.getByRole('textbox', { name: 'Cantidad de Taladro' }) as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '' } });
    fireEvent.blur(quantity);
    expect(quantity.value).toBe('1');
  });
});
