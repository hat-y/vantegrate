// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminAppDto, AdminNavigationDto, AdminTabDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';

let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
}));

import { NavigationAdminPage } from '../NavigationAdminPage';

/** Same stateful fake of the BFF as NavigationAdminPage.test.tsx. */
const TS = '2026-01-01T00:00:00.000Z';
const tab = (slug: string, label: string, over: Partial<AdminTabDto> = {}): AdminTabDto => ({
  slug,
  label,
  componentKey: 'X',
  licensed: true,
  config: {},
  sortOrder: 0,
  isActive: true,
  isSystem: true,
  createdAt: TS,
  updatedAt: TS,
  ...over,
});
const app = (slug: string, label: string, tabs: AdminTabDto[], over: Partial<AdminAppDto> = {}): AdminAppDto => ({
  slug,
  label,
  licensed: true,
  sortOrder: 0,
  isActive: true,
  isSystem: true,
  createdAt: TS,
  updatedAt: TS,
  tabs,
  ...over,
});

type Call = { method: string; url: string; body: unknown };
let state: AdminAppDto[];
let calls: Call[];
let products: AdminNavigationDto['products'];
let forced: { status: number; body: unknown } | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, code: string, message = 'English detail') =>
  json({ code, status, message, error: 'Title' }, status);
const renumber = () => {
  state.forEach((a, i) => {
    a.sortOrder = i;
    a.tabs.forEach((t, j) => (t.sortOrder = j));
  });
};

function route(url: string, init: RequestInit | undefined): Response {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, url, body });
  if (forced) return json(forced.body, forced.status);
  const path = url.replace('/api/setup/navigation', '');
  if (method === 'GET' && path === '') return json({ apps: state, products } satisfies AdminNavigationDto);
  if (method === 'POST' && path === '/apps') {
    if (state.some((a) => a.slug === body.slug)) return problem(409, 'DUPLICATE_APP');
    state.push(app(body.slug, body.label, [], { isSystem: false }));
    renumber();
    return json(state[state.length - 1], 201);
  }
  if (method === 'PUT' && path === '/apps/order') {
    const cur = state.map((a) => a.slug).sort();
    if (JSON.stringify([...body.slugs].sort()) !== JSON.stringify(cur)) return problem(422, 'INVALID_ORDER');
    state = body.slugs.map((s: string) => state.find((a) => a.slug === s)!);
    renumber();
    return json({ apps: state });
  }
  const m = path.match(/^\/apps\/([^/]+)(?:\/tabs(?:\/([^/]+))?)?$/);
  const o = path.match(/^\/apps\/([^/]+)\/tabs\/order$/);
  if (o && method === 'PUT') {
    const a = state.find((x) => x.slug === o[1])!;
    const cur = a.tabs.map((t) => t.slug).sort();
    if (JSON.stringify([...body.slugs].sort()) !== JSON.stringify(cur)) return problem(422, 'INVALID_ORDER');
    a.tabs = body.slugs.map((s: string) => a.tabs.find((t) => t.slug === s)!);
    renumber();
    return json(a);
  }
  if (m) {
    const a = state.find((x) => x.slug === m[1]);
    if (!a) return problem(404, 'APP_NOT_FOUND');
    if (method === 'PATCH' && !path.includes('/tabs')) {
      Object.assign(a, body);
      return json(a);
    }
    if (method === 'POST' && path.endsWith('/tabs')) {
      if (a.tabs.some((t) => t.slug === body.slug)) return problem(409, 'DUPLICATE_TAB');
      if (body.objectApiName === 'Nope') return problem(422, 'INVALID_OBJECT');
      a.tabs.push(tab(body.slug, body.label, { componentKey: body.componentKey, objectApiName: body.objectApiName, isSystem: false }));
      renumber();
      return json(a.tabs[a.tabs.length - 1], 201);
    }
    if (method === 'PATCH' && m[2]) {
      if (body.label === 'Invalida') {
        return json({ code: 'VALIDATION_ERROR', status: 400, errors: [{ pointer: '/label' }] }, 400);
      }
      const t = a.tabs.find((x) => x.slug === m[2]);
      if (!t) return problem(404, 'TAB_NOT_FOUND');
      Object.assign(t, body);
      return json(t);
    }
  }
  return json({ message: 'no route' }, 404);
}

beforeEach(() => {
  calls = [];
  products = [];
  forced = null;
  state = [
    app('sellium', 'Sellium', [tab('chat-console', 'Chat Console'), tab('customers', 'Clientes', { objectApiName: 'Customer', componentKey: undefined })]),
    app('arconte', 'Arconte', [tab('process', 'Procesar')]),
    app('oculta', 'Vieja', [], { isActive: false, isSystem: false }),
  ];
  renumber();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => route(url, init)),
  );
});
afterEach(() => {
  cleanup();
  // The lists keep their filters in the address bar, which jsdom shares between tests.
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

function open(query = '') {
  search = query;
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <NavigationAdminPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
const writes = () => calls.filter((c) => c.method !== 'GET');
const row = (slug: string) => document.querySelector<HTMLElement>(`tr[data-row="${slug}"]`)!;
const rows = () => [...document.querySelectorAll('tr[data-row]')].map((r) => r.getAttribute('data-row'));
const loaded = () => waitFor(() => expect(document.querySelector('tr[data-row]')).toBeTruthy());
const menuOf = (label: string) => screen.getByRole('button', { name: `Acciones de «${label}»` });
function choose(label: string, item: string) {
  fireEvent.click(menuOf(label));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}
const items = (label: string) => {
  fireEvent.click(menuOf(label));
  const found = screen.getAllByRole('menuitem').map((i) => i.textContent);
  fireEvent.click(menuOf(label));
  return found;
};
const preview = () => within(screen.getByRole('region', { name: 'Así se ve arriba' }));
function drag(from: string, to: string) {
  const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
  fireEvent.dragStart(row(from), { dataTransfer });
  fireEvent.dragOver(row(to), { dataTransfer });
  fireEvent.drop(row(to), { dataTransfer });
}

describe('products the company does not have (T24)', () => {
  const REVIO = { slug: 'revio', label: 'Revio', description: 'Reseñas de tus clientes.', licensed: false };
  const NOVA = { slug: 'nova', label: 'Nova', description: 'Otra cosa.', licensed: false };
  const revio = () => within(row('revio'));

  it('lists them after the apps as «No contratada», with nothing that opens or changes them', async () => {
    products = [REVIO, NOVA];
    open();
    await loaded();
    expect(rows()).toEqual(['sellium', 'arconte', 'oculta', 'revio', 'nova']);
    expect(screen.getByText('5 de 5 apps')).toBeTruthy();
    expect(revio().getByText('No contratada')).toBeTruthy();
    expect(revio().getByText('Reseñas de tus clientes.')).toBeTruthy();
    expect(revio().getByText('Consultanos para sumarla')).toBeTruthy();
    expect(revio().queryByRole('link')).toBeNull();
    expect(revio().queryByRole('button')).toBeNull();
    expect(row('revio').getAttribute('draggable')).not.toBe('true');
    // Its own mark; a product without one shows its initial.
    expect(row('revio').querySelector('svg[aria-label="Revio"], [data-mark="revio"]')).toBeTruthy();
    expect(within(row('nova')).getByText('N')).toBeTruthy();
  });

  it('never sends them when the apps are reordered', async () => {
    products = [REVIO];
    open();
    await loaded();
    choose('Sellium', 'Bajar');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ slugs: ['arconte', 'sellium', 'oculta'] });
  });

  it.each([
    ['q=rev', ['revio']],
    ['estado=no-contratadas', ['revio']],
    ['estado=contratadas', ['sellium', 'arconte', 'oculta']],
  ])('?%s shows %j', async (query, shown) => {
    products = [REVIO];
    window.history.replaceState(null, '', `/?${query}`);
    open(query);
    await loaded();
    expect(rows()).toEqual(shown);
    expect(screen.getByText(`${shown.length} de 4 apps`)).toBeTruthy();
  });
});

describe('Apps de la empresa', () => {
  it('lists every app with its screens and state, hidden and not contracted ones marked', async () => {
    state.push(app('compras', 'Compras', [], { licensed: false }));
    renumber();
    const view = open();
    await loaded();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Apps de la empresa');
    expect(rows()).toEqual(['sellium', 'arconte', 'oculta', 'compras']);
    expect(within(row('sellium')).getByRole('link', { name: 'Sellium' }).getAttribute('href')).toBe(
      '/setup/administracion/navegacion?app=sellium',
    );
    expect(within(row('sellium')).getByText('Contratada')).toBeTruthy();
    expect(within(row('sellium')).getByText('2')).toBeTruthy();
    expect(within(row('oculta')).getByText('Oculta')).toBeTruthy();
    expect(within(row('compras')).getByText('No contratada')).toBeTruthy();
    expect(screen.getByText('4 de 4 apps')).toBeTruthy();
    // People who enter are only shown once the server can count them.
    expect(screen.queryByText(/Personas que entran/i)).toBeNull();
    expect(items('Sellium')).toEqual(['Cambiar nombre', 'Subir', 'Bajar']);
    expect(items('Vieja')).toEqual(['Cambiar nombre', 'Subir', 'Bajar', 'Mostrar']);
    view.unmount();
    expect(writes()).toEqual([]);
  });

  it('searches and filters by state', async () => {
    state.push(app('compras', 'Compras', [], { licensed: false }));
    renumber();
    open();
    await loaded();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'no' } });
    expect(rows()).toEqual(['compras']);
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'arc' } });
    expect(rows()).toEqual(['arconte']);
    expect(screen.getByText('1 de 4 apps')).toBeTruthy();
    // A partial list cannot be reordered.
    fireEvent.click(menuOf('Arconte'));
    expect((screen.getByRole('menuitem', { name: 'Subir' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves an app from its menu with the full-list PUT and keeps the focus on it', async () => {
    open();
    await loaded();
    menuOf('Arconte').focus();
    choose('Arconte', 'Subir');
    await waitFor(() => expect(rows()).toEqual(['arconte', 'sellium', 'oculta']));
    expect(writes()).toEqual([
      { method: 'PUT', url: '/api/setup/navigation/apps/order', body: { slugs: ['arconte', 'sellium', 'oculta'] } },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(menuOf('Arconte')));
  });

  it('moves an app by dragging its row', async () => {
    open();
    await loaded();
    drag('oculta', 'sellium');
    await waitFor(() => expect(rows()).toEqual(['oculta', 'sellium', 'arconte']));
    expect(writes()[0].body).toEqual({ slugs: ['oculta', 'sellium', 'arconte'] });
  });

  it('shows a hidden app again, with isActive only', async () => {
    open();
    await loaded();
    choose('Vieja', 'Mostrar');
    await waitFor(() => expect(within(row('oculta')).queryByText('Oculta')).toBeNull());
    expect(writes()).toEqual([
      { method: 'PATCH', url: '/api/setup/navigation/apps/oculta', body: { isActive: true } },
    ]);
    await screen.findByText('Mostraste la app «Vieja».');
  });

  it('renames in a window, sending only the label; an unchanged name sends nothing', async () => {
    open();
    await loaded();
    choose('Sellium', 'Cambiar nombre');
    let dialog = within(screen.getByRole('dialog', { name: 'Cambiar nombre' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes()).toEqual([]);

    choose('Sellium', 'Cambiar nombre');
    dialog = within(screen.getByRole('dialog', { name: 'Cambiar nombre' }));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: ' Ventas ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Renombraste la app «Sellium» a «Ventas».');
    expect(writes()).toEqual([
      { method: 'PATCH', url: '/api/setup/navigation/apps/sellium', body: { label: 'Ventas' } },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the window open with the reason when a rename is refused', async () => {
    open('app=arconte');
    await loaded();
    choose('Procesar', 'Cambiar nombre');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Invalida' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('El nombre es obligatorio (máximo 80 caracteres).');
    expect(dialog.getByLabelText('Nombre')).toBeTruthy();
  });

  it('explains a stale order and reloads the list', async () => {
    open();
    await loaded();
    state.push(app('nueva', 'Nueva', []));
    renumber();
    choose('Arconte', 'Subir');
    expect((await screen.findByRole('alert')).textContent).toContain('La lista cambió');
    await waitFor(() => expect(rows()).toContain('nueva'));
    expect(screen.queryByText('Moviste la app «Arconte».')).toBeNull();
  });

  it('shows the permission message on 403', async () => {
    forced = { status: 403, body: { error: 'No tenés permiso para administrar la configuración.' } };
    open();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'No tenés permiso para administrar la configuración.',
    );
  });

  it('keeps the whole old page at ?vista=completa', async () => {
    open('vista=completa');
    expect(await screen.findByRole('form', { name: 'Crear app' })).toBeTruthy();
  });
});

describe('The page of one app', () => {
  beforeEach(() => {
    state[0].tabs.push(tab('escondida', 'Escondida', { isActive: false }), tab('extra', 'Extra', { licensed: false }));
    renumber();
  });

  it('lists its screens and previews only the ones people can see', async () => {
    const view = open('app=sellium');
    await loaded();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sellium');
    expect(screen.getByRole('link', { name: 'Apps de la empresa' }).getAttribute('href')).toBe(
      '/setup/administracion/navegacion',
    );
    expect(rows()).toEqual(['chat-console', 'customers', 'escondida', 'extra']);
    expect(within(row('escondida')).getByText('Oculta')).toBeTruthy();
    expect(within(row('extra')).getByText('No contratada')).toBeTruthy();
    expect(screen.getByText('4 de 4 pantallas')).toBeTruthy();
    expect(preview().getByText('Chat Console')).toBeTruthy();
    expect(preview().getByText('Clientes')).toBeTruthy();
    expect(preview().queryByText('Escondida')).toBeNull();
    expect(preview().queryByText('Extra')).toBeNull();
    expect(screen.queryByText(/Quién entra/i)).toBeNull();
    expect(items('Chat Console')).toEqual(['Cambiar nombre', 'Subir', 'Bajar']);
    view.unmount();
    expect(writes()).toEqual([]);
  });

  it('previews nothing for a hidden app', async () => {
    state[2].tabs.push(tab('t', 'Algo'));
    open('app=oculta');
    await loaded();
    expect(preview().queryByText('Algo')).toBeNull();
    expect(preview().getByText(/nadie la ve/)).toBeTruthy();
  });

  it('orders screens by menu and by drag, sending every slug, and shows a hidden one', async () => {
    open('app=sellium');
    await loaded();
    choose('Clientes', 'Subir');
    await screen.findByText('Moviste la pantalla «Clientes».');
    expect(writes()[0]).toEqual({
      method: 'PUT',
      url: '/api/setup/navigation/apps/sellium/tabs/order',
      body: { slugs: ['customers', 'chat-console', 'escondida', 'extra'] },
    });
    await waitFor(() => expect(document.activeElement).toBe(menuOf('Clientes')));

    drag('customers', 'extra');
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ slugs: ['chat-console', 'escondida', 'extra', 'customers'] });

    await waitFor(() => expect(rows()[1]).toBe('escondida'));
    choose('Escondida', 'Mostrar');
    await screen.findByText('Mostraste la pantalla «Escondida».');
    expect(writes()[2]).toEqual({
      method: 'PATCH',
      url: '/api/setup/navigation/apps/sellium/tabs/escondida',
      body: { isActive: true },
    });
  });

  it('says so when the app is not there', async () => {
    open('app=nada');
    expect(await screen.findByText('Esa app ya no existe.')).toBeTruthy();
  });
});
