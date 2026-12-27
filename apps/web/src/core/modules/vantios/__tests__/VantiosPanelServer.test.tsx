// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetNavigationStore, seedNavigationForTests } from '@/core/navigation/navigationStore';
import { createNavApp } from '@/core/navigation/createNavApp';

const route = vi.hoisted(() => ({ path: '/arconte/mesa' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.path, useRouter: () => ({ refresh: vi.fn() }) }));

import { VantiosChat } from '../VantiosChat';
import { PREFS_KEY } from '../prefs';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const thread = (id: string, title: string) => ({
  id,
  title,
  appSlug: 'arconte',
  createdAt: '2026-12-03T15:00:00Z',
  updatedAt: '2026-12-03T15:00:00Z',
});

interface Call {
  url: string;
  method: string;
  body?: unknown;
}
let calls: Call[];
let routes: (url: string, method: string, body: unknown) => Response | undefined;

beforeEach(() => {
  calls = [];
  routes = () => undefined;
  route.path = '/arconte/mesa';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      return routes(url, method, body) ?? json({}, 404);
    }),
  );
  seedNavigationForTests([
    createNavApp({
      id: 'arconte',
      label: 'Arconte',
      icon: 'arconte',
      tabs: [{ id: 'mesa', label: 'Mesa de entrada', slug: 'mesa', componentKey: 'ArconteMesaPage' }],
    }),
    createNavApp({
      id: 'sellium',
      label: 'Sellium',
      icon: 'sellium',
      tabs: [{ id: 'pedidos', label: 'Pedidos', slug: 'pedidos', componentKey: 'SelliumPedidosPage' }],
    }),
  ]);
});

afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
});

async function openPanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir VantiOS' }));
  return screen.findByRole('complementary', { name: 'VantiOS' });
}

const called = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

describe('welcome suggestions come from /api/ai/suggestions per app', () => {
  it('asks for the app of the current view and shows the questions the tenant configured', async () => {
    routes = (url) =>
      url === '/api/ai/suggestions?app=arconte'
        ? json({ app: 'arconte', isDefault: false, questions: ['¿Qué facturas vencen esta semana?', '¿Quién aprobó el DOC-104?'] })
        : undefined;
    render(<VantiosChat username="Lucía" />);
    const panel = await openPanel();
    await within(panel).findByRole('button', { name: '¿Qué facturas vencen esta semana?' });
    expect(within(panel).getByRole('button', { name: '¿Quién aprobó el DOC-104?' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: '¿Por qué hay documentos con alertas hoy?' })).toBeNull();
    expect(called('GET', '/api/ai/suggestions?app=arconte')).toHaveLength(1);
  });

  it('asks again with the other app when the view belongs to it', async () => {
    route.path = '/sellium/pedidos';
    routes = (url) =>
      url === '/api/ai/suggestions?app=sellium'
        ? json({ app: 'sellium', isDefault: true, questions: ['¿Cuántos pedidos quedaron sin despachar?'] })
        : undefined;
    render(<VantiosChat username="Lucía" />);
    const panel = await openPanel();
    await within(panel).findByRole('button', { name: '¿Cuántos pedidos quedaron sin despachar?' });
    expect(called('GET', '/api/ai/suggestions?app=sellium')).toHaveLength(1);
    expect(called('GET', '/api/ai/suggestions?app=arconte')).toHaveLength(0);
  });

  it('keeps the built-in questions when the server has none to give', async () => {
    render(<VantiosChat username="Lucía" />);
    const panel = await openPanel();
    expect(within(panel).getByRole('button', { name: '¿Por qué hay documentos con alertas hoy?' })).toBeTruthy();
  });
});

describe('history uses GET /api/ai/threads', () => {
  it('lists the first page, asks for the next one with the cursor, and does not repeat a conversation', async () => {
    routes = (url) => {
      if (url === '/api/ai/threads') {
        return json({ items: [thread('t1', 'Alertas de hoy'), thread('t2', 'Pedidos sin despachar')], nextCursor: 'c1' });
      }
      if (url === '/api/ai/threads?cursor=c1') {
        return json({ items: [thread('t2', 'Pedidos sin despachar'), thread('t3', 'Facturas de fletes')] });
      }
      return undefined;
    };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
    await screen.findByText('Alertas de hoy');
    expect(screen.getByText('Pedidos sin despachar')).toBeTruthy();
    expect(screen.queryByText('Facturas de fletes')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    await screen.findByText('Facturas de fletes');
    expect(screen.getAllByText('Pedidos sin despachar')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Ver más' })).toBeNull();
    expect(called('GET', '/api/ai/threads?cursor=c1')).toHaveLength(1);
    expect(screen.getByText('Las conversaciones se guardan el tiempo que define tu administrador.')).toBeTruthy();
  });

  it('keeps the loaded conversations and says so when the next page fails', async () => {
    routes = (url) => {
      if (url === '/api/ai/threads') return json({ items: [thread('t1', 'Alertas de hoy')], nextCursor: 'c1' });
      if (url === '/api/ai/threads?cursor=c1') return json({}, 500);
      return undefined;
    };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
    await screen.findByText('Alertas de hoy');
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudieron cargar más conversaciones.');
    expect(screen.getByText('Alertas de hoy')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ver más' })).toBeTruthy();
  });

  it('opens the chosen conversation with its messages', async () => {
    routes = (url) => {
      if (url === '/api/ai/threads') return json({ items: [thread('t9', 'Alertas de hoy')] });
      if (url === '/api/ai/threads/t9') {
        return json({
          ...thread('t9', 'Alertas de hoy'),
          messages: [
            { id: 'm1', role: 'user', content: '¿Qué alertas hay?', toolTrace: [], createdAt: '2026-12-03T15:00:00Z' },
            { id: 'm2', role: 'assistant', content: 'Hay 3 documentos con alertas.', toolTrace: [], createdAt: '2026-12-03T15:00:05Z' },
          ],
        });
      }
      return undefined;
    };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
    fireEvent.click(await screen.findByRole('button', { name: /Alertas de hoy/ }));
    await screen.findByText('Hay 3 documentos con alertas.');
    expect(screen.getByText('¿Qué alertas hay?')).toBeTruthy();
    expect(called('GET', '/api/ai/threads/t9')).toHaveLength(1);
  });
});

describe('preferences persist through /api/ai/prefs', () => {
  const serverPrefs = { showSteps: true, openWithContext: true, enterSends: true, voiceLanguage: 'es-AR' };

  it('PUTs the whole preference set when a switch is toggled, keeping the voice language', async () => {
    routes = (url, method) => {
      if (url === '/api/ai/prefs' && method === 'GET') return json({ ...serverPrefs, voiceLanguage: 'es-UY' });
      if (url === '/api/ai/prefs' && method === 'PUT') return json({});
      return undefined;
    };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
    const sw = screen.getByRole('switch', { name: 'Enviar con Enter' });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}').voiceLanguage).toBe('es-UY'));

    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(called('PUT', '/api/ai/prefs')).toHaveLength(1));
    expect(called('PUT', '/api/ai/prefs')[0].body).toEqual({
      showSteps: true,
      openWithContext: true,
      enterSends: false,
      voiceLanguage: 'es-UY',
    });
  });

  it('adopts what the server stored for this person', async () => {
    routes = (url, method) =>
      url === '/api/ai/prefs' && method === 'GET' ? json({ ...serverPrefs, showSteps: false }) : undefined;
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Mostrar los pasos de las herramientas' }).getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
  });

  it('keeps the choice locally when the server cannot be reached', async () => {
    routes = (url, method) => {
      if (url === '/api/ai/prefs' && method === 'PUT') throw new TypeError('network error');
      return undefined;
    };
    render(<VantiosChat username="Lucía" />);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Preferencias de VantiOS' }));
    const sw = screen.getByRole('switch', { name: 'Abrir con el contexto de la pantalla' });
    fireEvent.click(sw);
    await waitFor(() => expect(called('PUT', '/api/ai/prefs')).toHaveLength(1));
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}').openWithContext).toBe(false);
  });
});
