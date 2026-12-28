// @vitest-environment jsdom
// Setup › Sellium › Canales, the web chat (S32).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChannelLineDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let params = new URLSearchParams();
  return {
    set(next: string) {
      params = new URLSearchParams(next);
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    get: () => params,
  };
});
vi.mock('next/navigation', async () => {
  const React = await import('react');
  const go = (href: string) => nav.set(href.includes('?') ? href.split('?')[1]! : '');
  return {
    usePathname: () => '/setup/sellium/canales',
    useRouter: () => ({ push: go, replace: go, back: () => nav.set('') }),
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
  };
});

import { CanalesPage } from '../CanalesPage';

const web = (over: Partial<ChannelLineDto> = {}): ChannelLineDto => ({
  id: 'w1',
  channel: 'Web',
  provider: 'web',
  externalLineId: 'web_abc123',
  displayName: 'Sitio',
  isActive: true,
  responder: 'assistant',
  accentColor: null,
  state: 'pending',
  connectionUnconfirmed: false,
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  ...over,
});

let lines: ChannelLineDto[];
let sites: Record<string, string[]>;
let lastMessage: string | null;
let calls: { method: string; url: string; body?: unknown }[];
let replies: Record<string, () => Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.url, c.body]);

beforeEach(() => {
  lines = [];
  sites = {};
  lastMessage = null;
  calls = [];
  replies = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      const reply = replies[`${method} ${url}`];
      if (reply) return reply();
      if (url === '/api/setup/channels') {
        return json({
          encryptionEnabled: true,
          lines,
          credentials: [{ kind: 'app_secret', configured: true }],
          figures: lines.map((l) => ({
            lineId: l.id,
            lastCustomerMessageAt: lastMessage,
            conversationsThisMonth: 0,
            answeredByAssistant: 0,
            answeredByPerson: 0,
            unanswered: 0,
          })),
        });
      }
      if (url.includes('/messages')) return json({ messages: [] });
      const site = /lines\/([^/]+)\/sites$/.exec(url);
      if (site) {
        const id = site[1]!;
        if (method === 'PUT') {
          sites[id] = body.sites;
          lines = lines.map((l) => (l.id === id ? { ...l, state: body.sites.length ? 'working' : 'pending' } : l));
        }
        return json({ sites: sites[id] ?? [], line: lines.find((l) => l.id === id) });
      }
      if (url === '/api/setup/channels/lines' && method === 'POST') {
        const created = web({ id: 'new', displayName: body.displayName });
        lines = [...lines, created];
        return json(created, 201);
      }
      if (method === 'PATCH') {
        const id = url.split('/').pop();
        lines = lines.map((l) => (l.id === id ? { ...l, ...body } : l));
        return json(lines.find((l) => l.id === id));
      }
      return json({}, 500);
    }),
  );
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  nav.set('');
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <CanalesPage canUseKeys={false} canReadMessages />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
const open = async (name = 'Sitio') => {
  fireEvent.click((await screen.findAllByRole('button', { name: `Abrir canal ${name}` }))[0]!);
  await screen.findByRole('heading', { level: 1, name });
};
const press = (name: string | RegExp, scope: HTMLElement = document.body) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name });
const copied = () => vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)![0];
const snippet = () =>
  `<script src="${window.location.origin}/chat-web.js" data-canal="web_abc123" async></script>`;
const sitesRow = () => screen.findByRole('button', { name: /^Sitios autorizados/ });

describe('Canales: a new web chat', () => {
  it('asks only the name, with no credentials reason', async () => {
    renderPage();
    await screen.findByText('Todavía no hay canales');
    press('Nuevo canal');
    const box = await dialog('Nuevo canal');
    fireEvent.change(within(box).getByLabelText('Tipo'), { target: { value: 'Web' } });
    expect(within(box).queryByLabelText('Identificador del número')).toBeNull();
    expect(box.textContent).not.toContain('credenciales externas');
    fireEvent.change(within(box).getByLabelText('Nombre'), { target: { value: ' Mi sitio ' } });
    press('Crear canal', box);
    expect(await screen.findByRole('heading', { level: 1, name: 'Mi sitio' })).toBeTruthy();
    expect(writes()).toEqual([['POST', '/api/setup/channels/lines', { channel: 'Web', displayName: 'Mi sitio' }]]);
  });
});

describe('Canales: web chats in the list', () => {
  it('shows the first site and how many more, readable, or that it is missing; searches by name', async () => {
    lines = [web({ state: 'working' }), web({ id: 'w2', displayName: 'Otro' })];
    sites = { w1: ['xn--caera-pta.com.ar', 'tienda.com'] };
    renderPage();
    const table = await screen.findByRole('table');
    await waitFor(() => expect(table.textContent).toContain('cañera.com.ar +1'));
    await waitFor(() => expect(table.textContent).toContain('Falta agregar tu sitio'));
    expect(table.textContent).toContain('Funcionando');
    expect(table.textContent).toContain('Falta conectar');
    fireEvent.change(screen.getByLabelText('Buscar canales'), { target: { value: 'otro' } });
    await waitFor(() => expect(within(table).queryByRole('button', { name: 'Abrir canal Sitio' })).toBeNull());
    expect(within(table).getByRole('button', { name: 'Abrir canal Otro' })).toBeTruthy();
  });
});

describe('Canales: the page of a web chat', () => {
  it('has its groups in order, the code in its own box, and no Meta rows or keys reason', async () => {
    lines = [web()];
    renderPage();
    await open();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent).slice(1, 7)).toEqual([
      'Estado',
      'Dónde aparece',
      'Código para tu sitio',
      'Cómo se ve',
      'Quién contesta',
      'Datos del canal',
    ]);
    expect(screen.getByText('Falta agregar tu sitio.')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Chat web' }).textContent).not.toContain('<script');
    expect(screen.getByText(snippet())).toBeTruthy();
    press('Copiar código');
    await waitFor(() => expect(copied()).toBe(snippet()));
    expect(document.body.textContent).not.toMatch(/credenciales|Meta/);
    expect(calls.some((c) => c.url.includes('external-credentials'))).toBe(false);
  });

  it('adds pasted addresses as bare hosts, shows them readable and saves the list', async () => {
    lines = [web()];
    renderPage();
    await open();
    press('Conectar');
    const box = await dialog('Sitios autorizados');
    const field = within(box).getByLabelText('Agregar un sitio');
    fireEvent.change(field, { target: { value: 'no es un sitio' } });
    press('Agregar', box);
    expect(within(box).getByText('No es una dirección de sitio válida.')).toBeTruthy();
    fireEvent.change(field, { target: { value: ' HTTPS://WWW.Cañera.com.ar/tienda?x=1 ' } });
    press('Agregar', box);
    expect(within(box).getByText('www.cañera.com.ar')).toBeTruthy();
    // What is still in the field goes too, once.
    fireEvent.change(field, { target: { value: 'tienda.com' } });
    press('Guardar cambios', box);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toEqual([
      ['PUT', '/api/setup/channels/lines/w1/sites', { sites: ['www.xn--caera-pta.com.ar', 'tienda.com'] }],
    ]);
    expect((await sitesRow()).textContent).toContain('www.cañera.com.ar, tienda.com');
    expect(screen.getAllByText('Funcionando')).toHaveLength(2);
  });

  it('removes a site, stops at 20 and says a rejected one at the field', async () => {
    lines = [web({ state: 'working' })];
    sites = { w1: Array.from({ length: 20 }, (_, i) => `s${i}.com`) };
    replies['PUT /api/setup/channels/lines/w1/sites'] = () =>
      json({ code: 'VALIDATION_ERROR', errors: [{ pointer: '/sites/0', detail: 'Escribí solo el dominio' }] }, 400);
    renderPage();
    await open();
    fireEvent.click(await screen.findByRole('button', { name: /^Sitios autorizados.*s0\.com/ }));
    const box = await dialog('Sitios autorizados');
    fireEvent.change(within(box).getByLabelText('Agregar un sitio'), { target: { value: 'uno-mas.com' } });
    press('Agregar', box);
    expect(within(box).getByText('Hasta 20 sitios.')).toBeTruthy();
    fireEvent.change(within(box).getByLabelText('Agregar un sitio'), { target: { value: '' } });
    press('Quitar s0.com', box);
    press('Guardar cambios', box);
    expect(await within(box).findByText('s1.com: Escribí solo el dominio')).toBeTruthy();
    expect((writes()[0]![2] as { sites: string[] }).sites).toHaveLength(19);
  });

  it('tells how to install it and copies the code with the steps', async () => {
    lines = [web()];
    renderPage();
    await open();
    press(/^Cómo instalarlo/);
    const box = await dialog('Cómo instalar el chat');
    expect(box.textContent).toContain('Antes del final de la página');
    expect(box.textContent).toContain(
      `Si tu sitio tiene una política de seguridad estricta, permití ${window.location.origin} para scripts y marcos.`,
    );
    press('Copiar instrucciones', box);
    await waitFor(() => expect(copied()).toContain(snippet()));
    expect(copied()).toContain('Antes del final de la página');
    expect(copied()).toContain('para scripts y marcos');
  });

  it('chooses the colour with a readable sample, and goes back to the one of Vantegrate', async () => {
    lines = [web()];
    renderPage();
    await open();
    press(/^Color/);
    let box = await dialog('Color del chat');
    const hex = within(box).getByLabelText('Código del color');
    fireEvent.change(hex, { target: { value: 'rojo' } });
    press('Guardar cambios', box);
    expect(within(box).getByText('El color se escribe como # y seis letras o números.')).toBeTruthy();
    expect(writes()).toEqual([]);
    const sample = within(box).getByTestId('bubble-sample');
    fireEvent.change(hex, { target: { value: '#FFEE00' } });
    expect(sample.getAttribute('style')).toContain('--vg-on-accent: black');
    fireEvent.change(within(box).getByLabelText('Color'), { target: { value: '#102030' } });
    expect(sample.getAttribute('style')).toContain('--vg-on-accent: white');
    press('Guardar cambios', box);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /^Color/ }).textContent).toContain('#102030');
    press(/^Color/);
    box = await dialog('Color del chat');
    press('Usar el de Vantegrate', box);
    press('Guardar cambios', box);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes().map((w) => w[2])).toEqual([{ accentColor: '#102030' }, { accentColor: null }]);
  });

  it('checks the connection from real data, with nothing of Meta', async () => {
    lines = [web()];
    renderPage();
    await open();
    press(/^Conexión/);
    let box = await dialog('Probar conexión');
    expect(box.textContent).toContain('PendienteHay un sitio autorizado');
    expect(box.textContent).toContain('PendientePrimer mensaje');
    expect(within(box).queryByRole('button', { name: /a mano/ })).toBeNull();
    sites = { w1: ['tienda.com'] };
    lastMessage = '2026-12-20T15:30:00Z';
    press('Probar de nuevo', box);
    await waitFor(() => expect(box.textContent).toContain('ListoHay un sitio autorizado'));
    await waitFor(() => expect(box.textContent).toContain('ListoPrimer mensaje'));
    box = await dialog('Probar conexión');
    expect(writes()).toEqual([]);
  });

  it('disconnects with a truthful text and connects again, without the keys grant', async () => {
    lines = [web({ state: 'working' })];
    sites = { w1: ['tienda.com'] };
    renderPage();
    await open();
    press('Desconectar canal');
    const confirm = await dialog('Desconectar «Sitio»');
    expect(confirm.textContent).toContain('El chat deja de aparecer en tu sitio');
    expect(confirm.textContent).toContain('Las conversaciones se conservan.');
    expect(confirm.textContent).not.toContain('claves');
    press('Desconectar', confirm);
    expect(await screen.findByRole('button', { name: 'Conectar canal' })).toBeTruthy();
    expect(screen.getAllByText('Desconectado')).toHaveLength(2);
    press('Conectar canal');
    expect(await screen.findByRole('button', { name: 'Desconectar canal' })).toBeTruthy();
    expect(writes()).toEqual([
      ['PATCH', '/api/setup/channels/lines/w1', { isActive: false }],
      ['PATCH', '/api/setup/channels/lines/w1', { isActive: true }],
    ]);
  });

  it('chooses who answers', async () => {
    lines = [web()];
    renderPage();
    await open();
    press(/^Responde/);
    const box = await dialog('Quién contesta');
    fireEvent.click(within(box).getByLabelText(/Solo personas/));
    press('Guardar cambios', box);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toEqual([['PATCH', '/api/setup/channels/lines/w1', { responder: 'people' }]]);
  });
});
