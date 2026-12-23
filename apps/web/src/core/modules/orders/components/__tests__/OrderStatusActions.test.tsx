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
  it('shows a button for each step the order says this person may run', () => {
    render(<OrderStatusActions orderId={ID} status="confirmado" steps={['ship', 'cancel']} />);
    expect(ids()).toEqual(['order-action-ship', 'order-action-cancel']);
  });

  it('renders nothing without steps (fail-closed), also when the order says none', () => {
    const { container, rerender } = render(
      <OrderStatusActions orderId={ID} status="borrador" steps={[]} />,
    );
    expect(container.firstChild).toBeNull();
    rerender(<OrderStatusActions orderId={ID} status="borrador" steps={undefined} />);
    expect(container.firstChild).toBeNull();
  });

  it('POSTs the exact action URL and refreshes on success', async () => {
    fetchMock.mockResolvedValue(jsonRes({ id: ID }));
    render(<OrderStatusActions orderId={ID} status="borrador" steps={['confirm', 'cancel']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(`/api/orders/${ID}/actions/confirm`, { method: 'POST' });
    expect(screen.queryByTestId('order-action-error')).toBeNull();
  });

  it('encodes the order id in the URL', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      jsonRes(url.includes('/actions/') ? {} : { id: 'a/b', data: { status: 'borrador' }, items: [], steps: ['confirm', 'cancel'] }),
    );
    render(<OrderStatusActions orderId="a/b" status="borrador" steps={['confirm', 'cancel']} />);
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
    render(<OrderStatusActions orderId={ID} status="borrador" steps={['confirm', 'cancel']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(copy);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows a Spanish fallback when the server cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    render(<OrderStatusActions orderId={ID} status="borrador" steps={['confirm', 'cancel']} />);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo contactar el servidor. Intentá de nuevo.',
    );
  });
});
