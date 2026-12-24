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
const CHAT_READ = 'tool.chat-console-read:execute';
const CHAT_MONTH = '/api/sellium/chat-month';
const month = {
  monthStart: '2026-12-01',
  today: '2026-12-22',
  daysInMonth: 31,
  activity: {
    conversations: 218,
    byDay: [
      { day: '2026-12-01', conversations: 8 },
      { day: '2026-12-22', conversations: 12 },
    ],
    byChannel: [
      { channel: 'Whatsapp', conversations: 190 },
      { channel: 'Email', conversations: 28 },
    ],
  },
  firstResponse: { medianSeconds: 250, answered: 215, unanswered: 3 },
  closing: { timed: 196, medianSeconds: 10_900, withoutPerson: 82 },
};
const emptyMonth = { monthStart: '2026-12-01', today: '2026-12-22', daysInMonth: 31 };

function serve(modules: string[], answers: Record<string, Answer> = {}, permissions: string[] = [CHAT_READ]) {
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
    [CHAT_MONTH]: { body: emptyMonth },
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
    expect(text(panel)).toContain('Esperan a una persona2');
    expect(text(panel)).toContain('Con el asistente4');
    expect(text(panel)).toContain('Pedidos sin confirmar7');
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

  it('shows the figures of the month with what each one is counted over, the chart and the channels', async () => {
    serve(BOTH, { [CHAT_MONTH]: { body: month } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('4 minPrimera respuesta'));
    expect(text(panel)).toContain('La mitad esperó menos. Sobre 215 chats nuevos con respuesta; 3 sin responder.');
    expect(text(panel)).toContain('3 hTiempo hasta cerrar');
    expect(text(panel)).toContain('Desde que el cliente escribe hasta el cierre. La mitad de 196 chats tardó menos.');
    expect(text(panel)).toContain('42 %Cerrados sin que responda una persona');
    expect(text(panel)).toContain('82 de 196 cerrados: los contestó solo el asistente.');
    expect(within(panel).getByRole('img', { name: /Chats por día de diciembre: 218 en el mes/ })).toBeTruthy();
    const table = within(panel).getByRole('table', { name: 'Chats por día' });
    // Only the days that happened.
    expect(within(table).getAllByRole('row')).toHaveLength(23);
    const channels = await region('Por dónde escriben este mes');
    expect(within(channels).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['WhatsApp190', 'Correo28']);
  });

  it('leaves out every figure of a month without cases, and says so in one line', async () => {
    serve(BOTH, { [CHAT_MONTH]: { body: emptyMonth } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('Todavía no escribió ningún cliente este mes.'));
    expect(text(panel)).not.toMatch(/Primera respuesta|Tiempo hasta cerrar|Cerrados sin|—/);
    expect(within(panel).queryByRole('img', { name: /Chats por día/ })).toBeNull();
    expect(screen.queryByRole('region', { name: /Por dónde escriben/ })).toBeNull();
  });

  it('says how many chats are still unanswered when none has a first answer', async () => {
    serve(BOTH, {
      [CHAT_MONTH]: { body: { ...month, firstResponse: { answered: 0, unanswered: 1 }, closing: undefined } },
    });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('1 chat nuevo sin responder.'));
    expect(text(panel)).not.toContain('Primera respuesta');
  });

  it('leaves the month figures out when they are refused', async () => {
    serve(BOTH, { [CHAT_MONTH]: { status: 403 } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('12Chats abiertos'));
    expect(text(panel)).not.toMatch(/Primera respuesta|este mes|No pudimos/);
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(screen.queryByRole('region', { name: /Por dónde escriben/ })).toBeNull();
  });

  it('says a failed read of the month with «Reintentar», and asks again', async () => {
    const fetchMock = serve(BOTH, { [CHAT_MONTH]: { status: 500 } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('No pudimos cargar los números del mes.'));
    expect(text(panel)).toContain('12Chats abiertos');
    expect(text(panel)).not.toContain('Primera respuesta');
    const asked = () => fetchMock.mock.calls.filter(([url]) => String(url) === CHAT_MONTH).length;
    const before = asked();
    fireEvent.click(within(panel).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(asked()).toBe(before + 1));
  });

  it('does not ask for the month without the permission to read chats', async () => {
    const fetchMock = serve(BOTH, {}, []);
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('12Chats abiertos'));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(CHAT_MONTH);
  });

  it('holds room for the month only while it loads, and shows the boxes below once the panel is done', async () => {
    for (const answer of [{ body: emptyMonth }, { status: 500 }]) {
      serve(BOTH, { [CHAT_MONTH]: answer });
      const panel = await region('Sellium');
      const held = () => panel.querySelector('[aria-busy="true"]')?.className ?? '';
      await waitFor(() => expect(held()).toContain('min-h-'));
      expect(screen.queryByRole('region', { name: 'Chats abiertos' })).toBeNull();
      await waitFor(() => expect(text(panel)).toContain('12Chats abiertos'));
      expect(panel.querySelector('[class*="min-h-["]')).toBeNull();
      await region('Chats abiertos');
      cleanup();
    }
  });

  it('says one closed chat in the singular', async () => {
    serve(BOTH, { [CHAT_MONTH]: { body: { ...month, closing: { timed: 1, medianSeconds: 60, withoutPerson: 1 } } } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain('1 de 1 cerrado: lo contestó solo el asistente.'));
  });

  it.each([
    [1, 'Al único cerrado no lo contestó solo el asistente.'],
    [12, 'A ninguno de los 12 cerrados lo contestó solo el asistente.'],
  ])('says in words that the assistant alone answered none of %i closed', async (timed, words) => {
    serve(BOTH, { [CHAT_MONTH]: { body: { ...month, closing: { timed, medianSeconds: 60, withoutPerson: 0 } } } });
    const panel = await region('Sellium');
    await waitFor(() => expect(text(panel)).toContain(words));
  });

  it('does not read the chat month without the chat licence', async () => {
    const fetchMock = serve(['sellium-orders']);
    await waitFor(async () => expect(text(await region('Sellium'))).toContain('40Clientes'));
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(CHAT_MONTH);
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
