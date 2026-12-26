// @vitest-environment jsdom
/** sellium-excel L7: while a load is saved the others may get a 503 `BUSY`: say it, keep, retry. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import OrderStatusActions from '../OrderStatusActions';

const BUSY = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';
const fetchMock = vi.fn();
const busy = () => new Response(JSON.stringify({ code: 'BUSY', message: BUSY }), { status: 503 });

beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a step of an order while the company is busy', () => {
  it('says so and runs the same step again, with its reason', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/actions/')
        ? fetchMock.mock.calls.filter((c) => String(c[0]).includes('/actions/')).length > 1
          ? new Response('{}', { status: 200 })
          : busy()
        : new Response(JSON.stringify({ id: 'o1', data: { status: 'borrador' }, items: [], steps: ['cancel'] }), { status: 200 }),
    );
    render(<OrderStatusActions orderId="o1" status="borrador" steps={['cancel']} />);
    fireEvent.click(screen.getByTestId('order-action-cancel'));
    const confirmIt = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar pedido' }) as HTMLButtonElement;
    await waitFor(() => expect(confirmIt.disabled).toBe(false));
    fireEvent.click(confirmIt);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(BUSY);
    fireEvent.click(within(alert).getByRole('button', { name: 'Probar de nuevo' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    const actions = fetchMock.mock.calls.filter((c) => String(c[0]).includes('/actions/'));
    expect(actions).toHaveLength(2);
    expect(actions[1]).toEqual(actions[0]);
  });
});
