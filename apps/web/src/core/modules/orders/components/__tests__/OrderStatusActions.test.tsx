// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import OrderStatusActions from '../OrderStatusActions';

const ID = '0192f0aa-0000-7000-8000-000000000001';
const fetchMock = vi.fn();

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ids = () => screen.queryAllByTestId(/^order-action-(?!error)/).map((e) => e.getAttribute('data-testid'));

describe('OrderStatusActions', () => {
  it('shows the buttons of the current status for a caller with orders:edit', () => {
    render(<OrderStatusActions orderId={ID} status="borrador" grants={['orders:edit']} />);
    expect(ids()).toEqual(['order-action-confirm', 'order-action-cancel']);
  });

  it('renders nothing without orders:edit (fail-closed), also with undefined grants', () => {
    const { container, rerender } = render(
      <OrderStatusActions orderId={ID} status="borrador" grants={['orders:read']} />,
    );
    expect(container.firstChild).toBeNull();
    rerender(<OrderStatusActions orderId={ID} status="borrador" grants={undefined} />);
    expect(container.firstChild).toBeNull();
  });

  it('hides rollback without modify_all and shows it with it', () => {
    const { rerender } = render(
      <OrderStatusActions orderId={ID} status="confirmado" grants={['orders:edit']} />,
    );
    expect(ids()).toEqual(['order-action-ship', 'order-action-cancel']);
    rerender(
      <OrderStatusActions
        orderId={ID}
        status="confirmado"
        grants={['orders:edit', 'orders:modify_all']}
      />,
    );
    expect(ids()).toEqual(['order-action-ship', 'order-action-cancel', 'order-action-rollback']);
  });

  it('renders nothing in a terminal status', () => {
    const { container } = render(
      <OrderStatusActions
        orderId={ID}
        status="entregado"
        grants={['orders:edit', 'orders:modify_all']}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('POSTs the exact action URL and refreshes on success', async () => {
    fetchMock.mockResolvedValue(jsonRes({ id: ID }));
    render(<OrderStatusActions orderId={ID} status="borrador" grants={['orders:edit']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(`/api/orders/${ID}/actions/confirm`, { method: 'POST' });
    expect(screen.queryByTestId('order-action-error')).toBeNull();
  });

  it('encodes the order id in the URL', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      jsonRes(url.includes('/actions/') ? {} : { id: 'a/b', data: { status: 'borrador' }, items: [] }),
    );
    render(<OrderStatusActions orderId="a/b" status="borrador" grants={['orders:edit']} />);
    fireEvent.click(screen.getByTestId('order-action-cancel'));
    const confirmIt = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar pedido' });
    await waitFor(() => expect((confirmIt as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmIt);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/objects/Order/records/a%2Fb');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/orders/a%2Fb/actions/cancel');
  });

  it.each([
    ['STOCK_INSUFFICIENT', 'No hay stock suficiente para confirmar el pedido.'],
    ['INVALID_STATE_TRANSITION', 'Ese cambio de estado no es válido para este pedido.'],
  ])('shows the Spanish message for %s and does not refresh', async (code, copy) => {
    fetchMock.mockResolvedValue(jsonRes({ code, message: 'english detail' }, 409));
    render(<OrderStatusActions orderId={ID} status="borrador" grants={['orders:edit']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(copy);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows a Spanish fallback when the server cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    render(<OrderStatusActions orderId={ID} status="borrador" grants={['orders:edit']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo contactar el servidor. Intentá de nuevo.',
    );
  });
});
