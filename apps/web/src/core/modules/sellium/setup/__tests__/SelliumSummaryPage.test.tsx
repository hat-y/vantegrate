// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { SelliumSummaryPage } from '../SelliumSummaryPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => '/setup/sellium/resumen',
}));

type Answer = { body?: unknown; status?: number };

const chat = { mine: 1, unassigned: 3, assigned: 9, needsHuman: 2, withAgent: 4, unread: 5, open: 12 };
const folders = {
  unfiledCount: 6,
  folders: [
    { id: 'f1', label: 'Ventas', sortOrder: 1, conversationCount: 9, archivedAt: null },
    { id: 'f2', label: 'Vieja', sortOrder: 2, conversationCount: 1, archivedAt: '2026-01-01T00:00:00Z' },
  ],
};
const BOTH = ['sellium-chat', 'sellium-orders'];

function serve(modules: string[], answers: Record<string, Answer> = {}, permissions: string[] = []) {
  const all: Record<string, Answer> = {
    '/api/auth/me': { body: { modules, user: { permissions } } },
    '/api/sellium/panel': {
      body: {
        ...(modules.includes('sellium-chat') ? { chat } : {}),
        ...(modules.includes('sellium-orders')
          ? { ordersToConfirm: 7, customersTotal: 40, productsActive: 15, lowStockProducts: { count: 3, items: [] } }
          : {}),
      },
    },
    '/api/setup/chat-folders': { body: folders },
    ...answers,
  };
  const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
    const answer = all[String(url)];
    if (!answer) throw new Error(`unexpected ${String(url)}`);
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<SelliumSummaryPage />, { wrapper: QueryTestWrapper });
  return fetchMock;
}

const region = (name: string) => screen.findByRole('region', { name });
const text = (element: HTMLElement) => element.textContent ?? '';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SelliumSummaryPage', () => {
  it('shows the figures of chat and orders, the chats of each folder and the links', async () => {
    serve(BOTH);
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('12Chats abiertos'));
    expect(text(panel)).toContain('Chat, clientes y pedidos');
    expect(text(panel)).toContain('2Esperan a una persona');
    expect(text(panel)).toContain('4Con el asistente');
    expect(text(panel)).toContain('7Pedidos sin confirmar');
    expect(text(panel)).toContain('Clientes40');
    expect(text(panel)).toContain('Productos activos15');
    expect(text(panel)).toContain('Con poco stock3');
    const open = await region('Chats abiertos');
    expect(text(open)).toContain('Con una persona asignada9');
    expect(text(open)).toContain('Sin asignar3');
    const byFolder = await region('Chats por carpeta');
    await waitFor(() => expect(text(byFolder)).toContain('Ventas9'));
    expect(text(byFolder)).toContain('Sin carpeta6');
    expect(text(byFolder)).not.toContain('Vieja');
    const links = await region('Ajustes de Sellium');
    expect(within(links).getByRole('link', { name: /Carpetas y reglas/ }).textContent).toContain('1 carpeta');
    expect(within(links).getByRole('link', { name: /Asistente del chat/ })).toBeTruthy();
    expect(within(links).queryByRole('link', { name: /Modelo de IA/ })).toBeNull();
  });

  it('links «Modelo de IA» with the VantiOS licence and the models grant', async () => {
    serve([...BOTH, 'vantios'], {}, ['tool.vantios-models:execute']);
    const links = await region('Ajustes de Sellium');
    const model = await within(links).findByRole('link', { name: /Modelo de IA/ });
    expect(model.getAttribute('href')).toBe('/setup/sellium/modelo-ia');
  });

  it('works with only the chat licence: no orders figures', async () => {
    serve(['sellium-chat']);
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('12Chats abiertos'));
    expect(text(panel)).not.toMatch(/Pedidos|Clientes|stock/);
  });

  it('works with only orders: no chat figure, box, link or folders read', async () => {
    const fetchMock = serve(['sellium-orders']);
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('7Pedidos sin confirmar'));
    expect(text(panel)).toContain('40Clientes');
    expect(text(panel)).not.toMatch(/Chat/);
    expect(screen.queryByRole('region', { name: /Chats/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Carpetas|Asistente/ })).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/setup/chat-folders');
  });

  it('leaves out what the caller may not read', async () => {
    serve(BOTH, { '/api/sellium/panel': { status: 403 }, '/api/setup/chat-folders': { status: 403 } });
    await region('Ajustes de Sellium');
    await waitFor(() => expect(screen.queryByText('Cargando…')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Sellium' })).toBeNull();
    expect(screen.queryByRole('region', { name: /Chats/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(screen.queryByText('0')).toBeNull();
  });

  it('says a failed read with «Reintentar», never a zero, and asks again', async () => {
    const fetchMock = serve(BOTH, {
      '/api/sellium/panel': { status: 500 },
      '/api/setup/chat-folders': { status: 500 },
    });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Reintentar' })).toHaveLength(2));
    expect(screen.queryByText('0')).toBeNull();
    const asked = () => fetchMock.mock.calls.filter(([url]) => String(url) === '/api/sellium/panel').length;
    const before = asked();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reintentar' })[0]);
    await waitFor(() => expect(asked()).toBe(before + 1));
  });
});
