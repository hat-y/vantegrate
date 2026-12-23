// @vitest-environment jsdom
// S18: after a change in Setup everything that shows it is up to date without a reload, and each
// resource is asked for once. Only HTTP (and the router) is mocked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/core/components/ui/Toast';
import { createTestQueryClient } from '@/core/lib/query/testUtils';
import { ensureNavigationLoaded, getNavigationSnapshot, resetNavigationStore } from '@/core/navigation/navigationStore';

const nav = vi.hoisted(() => ({ refresh: vi.fn(), search: '' }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/setup',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: nav.refresh }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { NavigationAdminPage } from '../NavigationAdminPage';
import { DefaultAppSelect } from '../DefaultAppSelect';
import { PermissionSetDetail } from '../PermissionSetDetail';
import { PermissionSetsPage } from '../PermissionSetsPage';
import { SetupShell } from '../SetupShell';
import { UsersPage } from '../UsersPage';

const AT = '2026-01-01T00:00:00.000Z';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let menuLabel: string;
let setLabel: string;
let calls: string[];

beforeEach(() => {
  menuLabel = 'Vieja';
  setLabel = 'Ventas';
  calls = [];
  nav.refresh.mockClear();
  nav.search = '';
  resetNavigationStore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url}`);
      if (url === '/api/navigation') {
        return json({ apps: [{ slug: 'sellium', label: menuLabel, sortOrder: 0, tabs: [] }] });
      }
      if (url === '/api/setup/navigation') {
        return json({
          apps: [{ slug: 'sellium', label: menuLabel, licensed: true, sortOrder: 0, isActive: false, isSystem: true, tabs: [] }],
        });
      }
      if (url.startsWith('/api/setup/navigation/') && method === 'PATCH') {
        menuLabel = 'Nueva';
        return json({});
      }
      if (url === '/api/setup/permission-sets' && method === 'GET') {
        return json([{ id: 's1', key: 'ventas', label: setLabel, grants: [], createdAt: AT, updatedAt: AT }]);
      }
      if (url === '/api/setup/permission-sets/ventas' && method === 'PUT') {
        setLabel = JSON.parse(String(init!.body)).label;
        menuLabel = 'Nueva';
        return json({ id: 's1', key: 'ventas', label: setLabel, grants: [], createdAt: AT, updatedAt: AT });
      }
      if (url === '/api/setup/permission-set-groups') return json({ groups: [] });
      if (url.endsWith('/assignments')) return json({ assignments: [] });
      if (url === '/api/setup/users') {
        return json({ users: [{ id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT }] });
      }
      if (url === '/api/setup/users/u1/invitation') return json({ state: 'accepted' });
      return json({ message: 'no route' }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  resetNavigationStore();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const menu = () => getNavigationSnapshot().apps.map((a) => a.LABEL);

function mount(ui: React.ReactNode, client = createTestQueryClient()) {
  const wrap = (node: React.ReactNode) => (
    <QueryClientProvider client={client}>
      <ToastProvider>{node}</ToastProvider>
    </QueryClientProvider>
  );
  const view = render(wrap(ui));
  return { client, ...view, rerender: (node: React.ReactNode) => view.rerender(wrap(node)) };
}

describe('the menu follows the changes made in Setup', () => {
  it('a change in «Apps de la empresa» re-reads the menu and the apps of the initial-app picker', async () => {
    await ensureNavigationLoaded();
    expect(menu()).toEqual(['Vieja']);
    mount(
      <>
        <NavigationAdminPage />
        <DefaultAppSelect id="d" value={null} onChange={() => {}} />
      </>,
    );
    const table = await screen.findByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: /Acciones de Vieja|Vieja/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Mostrar/ }));
    await waitFor(() => expect(menu()).toEqual(['Nueva']));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Nueva' })).toBeTruthy());
    // One resource, one request per read: the list and the picker share it.
    expect(calls.filter((c) => c === 'GET /api/setup/navigation')).toHaveLength(2);
  });

  it('saving a permission set re-reads the menu and asks the server frame to repaint', async () => {
    await ensureNavigationLoaded();
    mount(
      <SetupShell sections={[]}>
        <PermissionSetDetail
          set={{ id: 's1', key: 'ventas', label: 'Ventas', description: null, grants: [], createdAt: AT, updatedAt: AT }}
          onSetUpdated={() => {}}
          onClone={() => {}}
          onDelete={() => {}}
        />
      </SetupShell>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Comercial' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(menu()).toEqual(['Nueva']));
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled());
  });
});

describe('lists that are already known', () => {
  it('the list of sets is read again when the page comes back, not kept from its first render', async () => {
    const initial = [{ id: 's1', key: 'ventas', label: 'Ventas', description: null, grants: [], createdAt: AT, updatedAt: AT }];
    const view = mount(<PermissionSetsPage initialSets={initial} />);
    expect(screen.getByRole('button', { name: 'Ventas' })).toBeTruthy();
    setLabel = 'Comercial';
    await view.client.invalidateQueries();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comercial' })).toBeTruthy());
  });

  it('pointing at a set asks for what its page needs', async () => {
    mount(<PermissionSetsPage initialSets={[{ id: 's1', key: 'ventas', label: 'Ventas', description: null, grants: [], createdAt: AT, updatedAt: AT }]} />);
    expect(calls).not.toContain('GET /api/setup/object-catalog');
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Ventas' }).closest('tr')!);
    await waitFor(() => expect(calls).toContain('GET /api/setup/object-catalog'));
    expect(calls).toContain('GET /api/setup/tab-catalog');
  });

  it('users seen once show at once on the next visit, and hovering a row asks for its detail ahead', async () => {
    const view = mount(<UsersPage />);
    const open = await screen.findByRole('button', { name: 'Abrir a Ana' });
    expect(calls).not.toContain('GET /api/setup/users/u1/invitation');
    fireEvent.mouseEnter(open.closest('tr')!);
    await waitFor(() => expect(calls).toContain('GET /api/setup/users/u1/invitation'));
    view.rerender(<p>otra página</p>);
    view.rerender(<UsersPage />);
    expect(screen.getByRole('button', { name: 'Abrir a Ana' })).toBeTruthy();
  });
});
