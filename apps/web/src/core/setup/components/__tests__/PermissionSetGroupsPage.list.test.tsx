// @vitest-environment jsdom
// Groups list (T6): the Setup header and crumbs, search, a Spanish placeholder, delete through a
// ConfirmDialog (never window.confirm) and toasts. Only HTTP is mocked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetGroupsPage } from '../PermissionSetGroupsPage';
import type { PermissionSetGroupDto } from '../../permissions/types';

const AT = '2026-01-01T00:00:00.000Z';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const groups: PermissionSetGroupDto[] = [
  { id: 'g1', key: 'ventas', label: 'Equipo de ventas', description: 'Atiende clientes', componentSets: [{ id: 's1', key: 'sales', label: 'Ventas' }], peopleAssigned: 7, createdAt: AT, updatedAt: AT },
  { id: 'g2', key: 'admin', label: 'Administración', description: null, componentSets: [], createdAt: AT, updatedAt: AT },
];

type Call = { method: string; url: string };
let calls: Call[];
let deleteFails: boolean;

beforeEach(() => {
  calls = [];
  deleteFails = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url });
      if (url === '/api/setup/navigation') return json({ apps: [] });
      if (method === 'DELETE' && url.startsWith('/api/setup/permission-set-groups/')) {
        return deleteFails ? json({ message: 'El grupo está en uso.' }, 409) : new Response(null, { status: 204 });
      }
      return json({ message: `unexpected ${method} ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage(props: Partial<React.ComponentProps<typeof PermissionSetGroupsPage>> = {}) {
  const confirm = vi.spyOn(window, 'confirm');
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PermissionSetGroupsPage initialGroups={groups} {...props} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  return { confirm };
}
const writes = () => calls.filter((c) => c.method !== 'GET');

describe('groups list', () => {
  it('has the Setup header with the crumbs /setup › Personas y acceso › Grupos de conjuntos', () => {
    renderPage();
    const crumbs = screen.getByRole('navigation', { name: 'Migas' });
    expect(crumbs.textContent).toBe('Configuración/Personas y acceso/Grupos de conjuntos');
    expect(within(crumbs).getByRole('link', { name: 'Configuración' }).getAttribute('href')).toBe('/setup');
    expect(screen.getByRole('heading', { level: 1, name: 'Grupos de conjuntos' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Administración / Usuario');
  });

  it('S6: shows the people assigned from the list response, «—» when the count is absent, with no extra request', () => {
    renderPage();
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    const cells = rows.map((r) => [r.querySelector('th')?.textContent, r.querySelectorAll('td')[2].textContent]);
    expect(cells).toEqual([
      ['Equipo de ventas', '7'],
      ['Administración', '—'],
    ]);
    expect(within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Nombre',
      'Para qué sirve',
      'Conjuntos',
      'Personas',
      'Acciones',
    ]);
    expect(calls.filter((c) => c.url.includes('/assignments'))).toEqual([]);
  });

  it('searches by name, API name or description and counts what it shows', () => {
    renderPage();
    const search = screen.getByLabelText('Buscar');
    expect(screen.getByRole('status').textContent).toBe('2 de 2');
    fireEvent.change(search, { target: { value: 'atiende' } });
    expect(screen.getByRole('button', { name: 'Equipo de ventas' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Administración' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('1 de 2');
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('Ningún grupo coincide con “zzz”.')).toBeTruthy();
  });

  it('asks in a ConfirmDialog before deleting; «Cancelar» sends nothing', async () => {
    const { confirm } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar «Equipo de ventas»' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('«Equipo de ventas»');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Equipo de ventas' })).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('deletes after confirming, drops the row and says so with a toast', async () => {
    const { confirm } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar «Equipo de ventas»' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Eliminaste el grupo «Equipo de ventas».')).toBeTruthy();
    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/setup/permission-set-groups/ventas' }]);
    expect(screen.queryByRole('button', { name: 'Equipo de ventas' })).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps the row and shows the backend message when deleting fails', async () => {
    deleteFails = true;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar «Administración»' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('El grupo está en uso.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Administración' })).toBeTruthy();
    expect(screen.queryByText(/Eliminaste el grupo/)).toBeNull();
  });
});

describe('group create form', () => {
  it('uses Spanish placeholders, not «Sales Bundle», and crumbs that end in Nuevo', () => {
    renderPage({ startCreate: true });
    const label = screen.getByLabelText(/Etiqueta/) as HTMLInputElement;
    expect(label.placeholder).toBe('Equipo de ventas');
    expect((screen.getByLabelText('Nombre de API') as HTMLInputElement).placeholder).toBe('equipo_de_ventas');
    expect(document.body.innerHTML).not.toContain('Sales Bundle');
    const crumbs = screen.getByRole('navigation', { name: 'Migas' });
    expect(crumbs.textContent).toBe('Configuración/Personas y acceso/Grupos de conjuntos/Nuevo');
  });

  it('creating shows a toast', async () => {
    const original = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) =>
        url === '/api/setup/permission-set-groups' && init?.method === 'POST'
          ? json({ id: 'g9', key: 'soporte', label: 'Soporte', componentSets: [], createdAt: AT, updatedAt: AT }, 201)
          : original(url, init),
      ),
    );
    renderPage({ startCreate: true });
    fireEvent.change(screen.getByLabelText(/Etiqueta/), { target: { value: 'Soporte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Creaste el grupo «Soporte».')).toBeTruthy();
  });
});

describe('group detail from the list', () => {
  it('deleting from the group screen goes through the same ConfirmDialog', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url });
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return json([], 200);
    }));
    const { confirm } = renderPage({ initialKey: 'ventas' });
    expect(screen.getByRole('heading', { level: 1, name: 'Equipo de ventas' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Eliminaste el grupo «Equipo de ventas».')).toBeTruthy();
    expect(writes()).toEqual([{ method: 'DELETE', url: '/api/setup/permission-set-groups/ventas' }]);
    expect(confirm).not.toHaveBeenCalled();
    // Back on the list.
    expect(screen.getByRole('heading', { level: 1, name: 'Grupos de conjuntos' })).toBeTruthy();
  });
});
