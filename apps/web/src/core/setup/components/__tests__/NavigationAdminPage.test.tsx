// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminAppDto, AdminNavigationDto, AdminTabDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { FullNavigationPage } from '../companyApps/FullNavigationPage';

/**
 * The network boundary is a stateful fake of the BFF (`/api/setup/navigation/**`)
 * that answers like the Rust admin routes: it keeps the order, refuses an order
 * that is not the full current list (422 INVALID_ORDER) and duplicate slugs
 * (409), and never offers a DELETE. Typeshare payloads.
 */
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
  if (method === 'GET' && path === '') return json({ apps: state, products: [] } satisfies AdminNavigationDto);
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
  vi.unstubAllGlobals();
});

function renderPage() {
  return render(
    <QueryTestWrapper>
      <ToastProvider>
        <FullNavigationPage />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
const writes = () => calls.filter((c) => c.method !== 'GET');
const appBox = (label: string) => screen.getByRole('region', { name: `App ${label}` });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('FullNavigationPage (?vista=completa)', () => {
  it('lists every app (hidden ones too) with its tabs, system and hidden markers', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    expect(calls[0]).toEqual({ method: 'GET', url: '/api/setup/navigation', body: undefined });
    const sellium = within(appBox('Sellium'));
    expect(sellium.getByText('Chat Console')).toBeTruthy();
    expect(sellium.getByText('Clientes')).toBeTruthy();
    // S13/S16: no slug, object or component name under the labels.
    expect(sellium.queryByText(/chat-console|Componente|Objeto/)).toBeNull();
    expect(sellium.getByText('Sistema')).toBeTruthy();
    expect(within(appBox('Arconte')).getByText('Procesar')).toBeTruthy();
    expect(within(appBox('Vieja')).getByText('Oculta')).toBeTruthy();
    // Never deleted: apps and tabs are only hidden.
    expect(screen.queryByRole('button', { name: /eliminar|borrar/i })).toBeNull();
  });

  it('renames an app with a PATCH carrying only the label', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    click('Renombrar app Sellium');
    fireEvent.change(screen.getByLabelText('Nuevo nombre de Sellium'), { target: { value: 'Ventas' } });
    click('Guardar nombre de Sellium');
    await screen.findByRole('region', { name: 'App Ventas' });
    expect(writes()).toEqual([
      { method: 'PATCH', url: '/api/setup/navigation/apps/sellium', body: { label: 'Ventas' } },
    ]);
  });

  it('hides a system app and shows it again (isActive only, never a delete)', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    click('Ocultar app Sellium');
    await within(appBox('Sellium')).findByText('Oculta');
    click('Mostrar app Sellium');
    await waitFor(() => expect(within(appBox('Sellium')).queryByText('Oculta')).toBeNull());
    expect(writes()).toEqual([
      { method: 'PATCH', url: '/api/setup/navigation/apps/sellium', body: { isActive: false } },
      { method: 'PATCH', url: '/api/setup/navigation/apps/sellium', body: { isActive: true } },
    ]);
  });

  it('reorders apps with the full-list PUT (hidden apps included)', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Arconte' });
    click('Subir app Arconte');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'PUT',
      url: '/api/setup/navigation/apps/order',
      body: { slugs: ['arconte', 'sellium', 'oculta'] },
    });
    await waitFor(() => {
      const regions = screen.getAllByRole('region', { name: /^App / }).map((r) => r.getAttribute('aria-label'));
      expect(regions).toEqual(['App Arconte', 'App Sellium', 'App Vieja']);
    });
  });

  it('cannot move the first app up nor the last one down', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    expect((screen.getByRole('button', { name: 'Subir app Sellium' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Bajar app Vieja' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('creates an app with slug and label', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    fireEvent.change(screen.getByLabelText('Nombre de la app'), { target: { value: 'Ventas' } });
    fireEvent.change(screen.getByLabelText('Identificador de la app'), { target: { value: 'ventas' } });
    click('Crear app');
    await screen.findByRole('region', { name: 'App Ventas' });
    expect(writes()).toEqual([
      { method: 'POST', url: '/api/setup/navigation/apps', body: { slug: 'ventas', label: 'Ventas' } },
    ]);
  });

  it('shows a Spanish message for a duplicate app (never the English detail)', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    fireEvent.change(screen.getByLabelText('Nombre de la app'), { target: { value: 'Otra' } });
    fireEvent.change(screen.getByLabelText('Identificador de la app'), { target: { value: 'sellium' } });
    click('Crear app');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Ya existe una app con ese identificador.');
    expect(alert.textContent).not.toContain('English detail');
    expect(screen.getByRole('form', { name: 'Crear app' }).contains(alert)).toBe(true);
    expect(screen.queryByText('Creaste la app «Otra».')).toBeNull();
  });

  it('adds a tab, renames and hides it, and reorders tabs with the full list', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    click('Agregar pestaña a Sellium');
    fireEvent.change(screen.getByLabelText('Nombre de la pestaña'), { target: { value: 'Panel' } });
    fireEvent.change(screen.getByLabelText('Identificador de la pestaña'), { target: { value: 'panel-x' } });
    fireEvent.change(screen.getByLabelText('Clave del componente'), { target: { value: 'PanelPage' } });
    click('Crear pestaña');
    await within(appBox('Sellium')).findByText('Panel');
    expect(writes()[0]).toEqual({
      method: 'POST',
      url: '/api/setup/navigation/apps/sellium/tabs',
      body: { slug: 'panel-x', label: 'Panel', componentKey: 'PanelPage' },
    });

    click('Renombrar pestaña Panel');
    fireEvent.change(screen.getByLabelText('Nuevo nombre de Panel'), { target: { value: 'Tablero' } });
    click('Guardar nombre de Panel');
    await within(appBox('Sellium')).findByText('Tablero');
    expect(writes()[1]).toEqual({
      method: 'PATCH',
      url: '/api/setup/navigation/apps/sellium/tabs/panel-x',
      body: { label: 'Tablero' },
    });

    click('Ocultar pestaña Tablero');
    await within(appBox('Sellium')).findByText('Oculta');
    expect(writes()[2]).toEqual({
      method: 'PATCH',
      url: '/api/setup/navigation/apps/sellium/tabs/panel-x',
      body: { isActive: false },
    });

    click('Subir pestaña Tablero');
    await waitFor(() => expect(writes()).toHaveLength(4));
    expect(writes()[3]).toEqual({
      method: 'PUT',
      url: '/api/setup/navigation/apps/sellium/tabs/order',
      body: { slugs: ['chat-console', 'panel-x', 'customers'] },
    });
  });

  it('sends an object tab by objectApiName and explains INVALID_OBJECT in Spanish', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Arconte' });
    click('Agregar pestaña a Arconte');
    fireEvent.change(screen.getByLabelText('Nombre de la pestaña'), { target: { value: 'Cosas' } });
    fireEvent.change(screen.getByLabelText('Identificador de la pestaña'), { target: { value: 'cosas' } });
    fireEvent.change(screen.getByLabelText('Objeto (API name)'), { target: { value: 'Nope' } });
    click('Crear pestaña');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('El objeto no existe o está desactivado.');
    // Next to the form that failed, not in another app's.
    expect(within(appBox('Arconte')).getByRole('alert')).toBe(alert);
    expect(writes()[0].body).toEqual({ slug: 'cosas', label: 'Cosas', objectApiName: 'Nope' });
  });

  it('explains a stale order (INVALID_ORDER) and reloads the list', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Arconte' });
    // Someone else created an app meanwhile: the page's list is now stale.
    state.push(app('nueva', 'Nueva', [], { isSystem: false }));
    renumber();
    click('Subir app Arconte');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('La lista cambió');
    await screen.findByRole('region', { name: 'App Nueva' });
    // The error stays next to the app whose arrow was pressed.
    expect(within(appBox('Arconte')).getByRole('alert').textContent).toContain('La lista cambió');
    expect(within(appBox('Sellium')).queryByRole('alert')).toBeNull();
  });

  it('shows the BFF permission message on 403 and the list is not rendered', async () => {
    forced = { status: 403, body: { error: 'No tenés permiso para administrar la configuración.' } };
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('No tenés permiso para administrar la configuración.');
    expect(screen.queryAllByRole('region', { name: /^App / })).toHaveLength(0);
  });

  it('explains that these apps and tabs are also what permission sets grant', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Apps y pestañas del menú');
    expect(
      screen.getByText(/Estas apps y pestañas son también lo que los conjuntos de permisos pueden otorgar\./),
    ).toBeTruthy();
  });

  it('confirms every successful change with a toast', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });

    click('Renombrar app Sellium');
    fireEvent.change(screen.getByLabelText('Nuevo nombre de Sellium'), { target: { value: 'Ventas' } });
    click('Guardar nombre de Sellium');
    await screen.findByText('Renombraste la app «Sellium» a «Ventas».');

    click('Ocultar app Ventas');
    await screen.findByText('Ocultaste la app «Ventas».');
    click('Mostrar app Ventas');
    await screen.findByText('Mostraste la app «Ventas».');

    click('Subir app Arconte');
    await screen.findByText('Moviste la app «Arconte».');

    fireEvent.change(screen.getByLabelText('Nombre de la app'), { target: { value: 'Compras' } });
    fireEvent.change(screen.getByLabelText('Identificador de la app'), { target: { value: 'compras' } });
    click('Crear app');
    await screen.findByText('Creaste la app «Compras».');

    click('Agregar pestaña a Compras');
    fireEvent.change(screen.getByLabelText('Nombre de la pestaña'), { target: { value: 'Panel' } });
    fireEvent.change(screen.getByLabelText('Identificador de la pestaña'), { target: { value: 'panel' } });
    fireEvent.change(screen.getByLabelText('Clave del componente'), { target: { value: 'PanelPage' } });
    click('Crear pestaña');
    await screen.findByText('Creaste la pestaña «Panel» en «Compras».');

    click('Ocultar pestaña Panel');
    await screen.findByText('Ocultaste la pestaña «Panel».');
    click('Subir pestaña Clientes');
    await screen.findByText('Moviste la pestaña «Clientes».');
  });

  it('shows a failed rename next to its row and keeps the editor open', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    click('Renombrar pestaña Procesar');
    fireEvent.change(screen.getByLabelText('Nuevo nombre de Procesar'), { target: { value: 'Invalida' } });
    click('Guardar nombre de Procesar');
    const alert = await within(appBox('Arconte')).findByRole('alert');
    expect(alert.textContent).toContain('El nombre es obligatorio (máximo 80 caracteres).');
    expect(within(appBox('Sellium')).queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Nuevo nombre de Procesar')).toBeTruthy();
    expect(screen.queryByText(/Renombraste/)).toBeNull();
  });

  it('does not show a success toast when the change failed', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'App Arconte' });
    state.push(app('nueva', 'Nueva', [], { isSystem: false }));
    renumber();
    click('Subir app Arconte');
    await within(appBox('Arconte')).findByRole('alert');
    expect(screen.queryByText('Moviste la app «Arconte».')).toBeNull();
  });

  it('sends nothing by opening or leaving the page', async () => {
    const view = renderPage();
    await screen.findByRole('region', { name: 'App Sellium' });
    view.unmount();
    expect(writes()).toEqual([]);
  });
});
