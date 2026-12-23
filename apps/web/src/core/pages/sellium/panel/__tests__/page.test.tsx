// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeQueryClient } from '@/core/lib/query/makeQueryClient';
import SelliumPanelPage from '../page';
import GlobalSearch from '@/core/components/ui/GlobalSearch';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/sellium/panel',
}));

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

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SelliumPanelPage', () => {
  it('«/» opens «Buscar pantalla» ready to type', async () => {
    fetchMock.mockReturnValue(reply(FULL));
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <GlobalSearch />
        <SelliumPanelPage />
      </QueryClientProvider>,
    );
    await screen.findByText('Atención prioritaria');
    fireEvent.keyDown(document.body, { key: '/' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar pantalla' })),
    );
  });

  it('renders priority KPIs, chat queues, low-stock items, and catalog totals with es-AR format and exact links', async () => {
    fetchMock.mockReturnValue(reply(FULL));
    renderPage();
    await screen.findByText('Atención prioritaria');
    expect(fetchMock).toHaveBeenCalledWith('/api/sellium/panel', expect.anything());

    const priority = screen.getByRole('region', { name: 'Atención prioritaria' });
    const priorityCases: Array<[RegExp, string, string]> = [
      [/Necesitan una persona/, '3', '/sellium/chat-console?view=needs'],
      [/Sin asignar/, '1.234', '/sellium/chat-console?view=unassigned'],
      [/Pedidos por confirmar/, '4', '/sellium/orders?filter[status]=borrador'],
      [/Productos con stock bajo/, '2', '/sellium/products?lowStock=1'],
    ];
    for (const [name, value, href] of priorityCases) {
      const link = within(priority).getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      expect(within(link).getByText(value)).toBeTruthy();
    }

    const conversations = screen.getByRole('region', { name: 'Conversaciones' });
    const queueCases: Array<[RegExp, string, string]> = [
      [/Necesitan una persona/, '3', '/sellium/chat-console?view=needs'],
      [/No leídas/, '5', '/sellium/chat-console?view=unread'],
      [/Sin asignar/, '1.234', '/sellium/chat-console?view=unassigned'],
      [/Abiertas/, '11', '/sellium/chat-console?view=open'],
      [/Asignadas a mí/, '2', '/sellium/chat-console?view=mine'],
    ];
    for (const [name, value, href] of queueCases) {
      const link = within(conversations).getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      expect(within(link).getByText(value)).toBeTruthy();
    }
    expect(within(conversations).getByRole('link', { name: /Abrir consola/ }).getAttribute('href')).toBe(
      '/sellium/chat-console',
    );

    const low = screen.getByRole('region', { name: 'Stock bajo' });
    expect(within(low).getByRole('link', { name: /Ver todos/ }).getAttribute('href')).toBe('/sellium/products?lowStock=1');
    expect(within(low).getByText('Yerba Mate 1kg')).toBeTruthy();
    expect(within(low).getByText('Disponible 2 · Mínimo 10')).toBeTruthy();
    expect(within(low).getByText('Azúcar')).toBeTruthy();
    expect(within(low).getByText('Disponible 0 · Mínimo 5')).toBeTruthy();

    const catalog = screen.getByRole('region', { name: 'Catálogo y cartera' });
    const customersLink = within(catalog).getByRole('link', { name: /Clientes/ });
    expect(customersLink.getAttribute('href')).toBe('/sellium/customers');
    expect(within(customersLink).getByText('321')).toBeTruthy();

    const productsLink = within(catalog).getByRole('link', { name: /Productos activos/ });
    expect(productsLink.getAttribute('href')).toBe('/sellium/products');
    expect(within(productsLink).getByText('45')).toBeTruthy();
  });

  it('shows at most 5 low-stock items while preserving the total count', async () => {
    const items = Array.from({ length: 7 }, (_, i) => ({
      id: `p${i}`,
      name: `Prod ${i}`,
      available: 1,
      minimum: 3,
    }));
    fetchMock.mockReturnValue(reply({ ...FULL, lowStockProducts: { count: 7, items } }));
    renderPage();
    await screen.findByText('Prod 0');
    expect(screen.getAllByText(/^Prod \d$/)).toHaveLength(5);
    const stockCard = within(screen.getByRole('region', { name: 'Atención prioritaria' })).getByRole(
      'link',
      { name: /Productos con stock bajo/ },
    );
    expect(within(stockCard).getByText('7')).toBeTruthy();
  });

  it('hides sections that come back null', async () => {
    fetchMock.mockReturnValue(
      reply({
        chat: null,
        ordersToConfirm: null,
        lowStockProducts: null,
        customersTotal: 8,
        productsActive: null,
      }),
    );
    renderPage();
    await screen.findByText('Clientes');
    expect(screen.queryByRole('region', { name: 'Atención prioritaria' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Conversaciones' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Stock bajo' })).toBeNull();
    expect(screen.queryByText('Productos activos')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Catálogo y cartera' })).getByText('8')).toBeTruthy();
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
    expect(screen.queryByRole('region', { name: 'Conversaciones' })).toBeNull();
  });

  it('says there is nothing to show when every section is null', async () => {
    fetchMock.mockReturnValue(
      reply({
        chat: null,
        ordersToConfirm: null,
        lowStockProducts: null,
        customersTotal: null,
        productsActive: null,
      }),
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

  it('refetches live metrics when clicking Actualizar', async () => {
    fetchMock.mockReturnValueOnce(reply(FULL));
    renderPage();
    await screen.findByText('Atención prioritaria');

    fetchMock.mockReturnValueOnce(reply({ ...FULL, ordersToConfirm: 9 }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => {
      const card = within(screen.getByRole('region', { name: 'Atención prioritaria' })).getByRole(
        'link',
        { name: /Pedidos por confirmar/ },
      );
      expect(within(card).getByText('9')).toBeTruthy();
    });
  });
});

describe('SelliumPanelPage after a failed refresh', () => {
  it('keeps the figures and says the refresh failed', async () => {
    fetchMock.mockReturnValueOnce(reply(FULL)).mockImplementation(() => reply({}, 500));
    renderPage();
    await screen.findByText('Atención prioritaria');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByText('Atención prioritaria')).toBeTruthy();
  });
});
