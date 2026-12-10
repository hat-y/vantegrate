// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeQueryClient } from '@/core/lib/query/makeQueryClient';
import SelliumPanelPage from '../page';

const fetchMock = vi.fn();

function reply(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <SelliumPanelPage />
    </QueryClientProvider>,
  );
}

const FULL = {
  chat: { mine: 2, unassigned: 1234, assigned: 7, needsHuman: 3, withAgent: 9, unread: 5, open: 11 },
  ordersToConfirm: 4,
  lowStockProducts: {
    count: 2,
    items: [
      { id: 'p1', name: 'Yerba Mate 1kg', available: 2, minimum: 10 },
      { id: 'p2', name: 'Azúcar', available: 0, minimum: 5 },
    ],
  },
  customersTotal: 321,
  productsActive: 45,
};

const card = (title: string) => screen.getByRole('link', { name: title }).parentElement as HTMLElement;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SelliumPanelPage', () => {
  it('renders each real value with es-AR format and links to its destination', async () => {
    fetchMock.mockReturnValue(reply(FULL));
    renderPage();
    await screen.findByText('Conversaciones sin asignar');
    expect(fetchMock).toHaveBeenCalledWith('/api/sellium/panel', expect.anything());

    const expected: Array<[string, string, string]> = [
      ['Conversaciones sin asignar', '1.234', '/sellium/chat-console?view=unassigned'],
      ['Necesitan una persona', '3', '/sellium/chat-console?view=needs'],
      ['No leídas', '5', '/sellium/chat-console?view=unread'],
      ['Abiertas', '11', '/sellium/chat-console?view=open'],
      ['Asignadas a mí', '2', '/sellium/chat-console?view=mine'],
      ['Pedidos por confirmar', '4', '/sellium/orders'],
      ['Productos con stock bajo', '2', '/sellium/products'],
      ['Clientes', '321', '/sellium/customers'],
      ['Productos activos', '45', '/sellium/products'],
    ];
    for (const [title, value, href] of expected) {
      expect(screen.getByRole('link', { name: title }).getAttribute('href')).toBe(href);
      expect(within(card(title)).getByText(value)).toBeTruthy();
    }
    const low = card('Productos con stock bajo');
    expect(within(low).getByText('Yerba Mate 1kg')).toBeTruthy();
    expect(within(low).getByText('Disponible 2 · Mínimo 10')).toBeTruthy();
    expect(within(low).getByText('Azúcar')).toBeTruthy();
    expect(within(low).getByText('Disponible 0 · Mínimo 5')).toBeTruthy();
  });

  it('shows at most 5 low-stock items', async () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, name: `Prod ${i}`, available: 1, minimum: 3 }));
    fetchMock.mockReturnValue(reply({ ...FULL, lowStockProducts: { count: 7, items } }));
    renderPage();
    await screen.findByText('Prod 0');
    expect(screen.getAllByText(/^Prod \d$/)).toHaveLength(5);
    expect(within(card('Productos con stock bajo')).getByText('7')).toBeTruthy();
  });

  it('hides sections that come back null', async () => {
    fetchMock.mockReturnValue(
      reply({ chat: null, ordersToConfirm: null, lowStockProducts: null, customersTotal: 8, productsActive: null }),
    );
    renderPage();
    await screen.findByText('Clientes');
    expect(screen.queryByText('Conversaciones sin asignar')).toBeNull();
    expect(screen.queryByText('Pedidos por confirmar')).toBeNull();
    expect(screen.queryByText('Productos con stock bajo')).toBeNull();
    expect(screen.queryByText('Productos activos')).toBeNull();
    expect(within(card('Clientes')).getByText('8')).toBeTruthy();
  });

  it('shows a calm "Todo al día" when every figure is zero', async () => {
    fetchMock.mockReturnValue(
      reply({
        chat: { mine: 0, unassigned: 0, assigned: 0, needsHuman: 0, withAgent: 0, unread: 0, open: 0 },
        ordersToConfirm: 0,
        lowStockProducts: { count: 0, items: [] },
        customersTotal: 0,
        productsActive: 0,
      }),
    );
    renderPage();
    expect(await screen.findByText('Todo al día')).toBeTruthy();
    expect(screen.queryByText('Conversaciones sin asignar')).toBeNull();
  });

  it('says there is nothing to show when every section is null', async () => {
    fetchMock.mockReturnValue(
      reply({ chat: null, ordersToConfirm: null, lowStockProducts: null, customersTotal: null, productsActive: null }),
    );
    renderPage();
    expect(await screen.findByText('No hay datos para mostrar')).toBeTruthy();
  });

  it('shows a loading state first', () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText('Cargando el panel…')).toBeTruthy();
  });

  it('shows a Spanish error with a retry that refetches', async () => {
    fetchMock.mockReturnValueOnce(reply({ title: 'boom' }, 500));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain('No pudimos cargar el panel.');
    fetchMock.mockReturnValue(reply(FULL));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText('Clientes')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains a 403 (no Sellium licence) without a retry button', async () => {
    fetchMock.mockReturnValue(reply({ code: 'MODULE_NOT_LICENSED' }, 403));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Tu empresa no tiene habilitado ningún módulo de Sellium.',
    );
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });
});
