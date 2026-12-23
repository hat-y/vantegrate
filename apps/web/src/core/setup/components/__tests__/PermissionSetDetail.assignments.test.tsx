// @vitest-environment jsdom
// «Personas» tab of a set: who holds it directly. Identifies users by email (Rust has no username)
// and, after the L3 audit, reports the truth: a refresh that fails does not turn a done change into
// an error, bulk actions show their errors, filters clear the selection and nothing uses
// window.confirm.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Assignment, PermissionSet, UsersResponse } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetDetail } from '../PermissionSetDetail';

const AT = '2026-01-01T00:00:00.000Z';
const ANA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const BETO = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a14';
const CARLA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a15';
const DANI = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a16';
const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Ventas',
  grants: ['customers:read'],
  createdAt: AT,
  updatedAt: AT,
};
const users: UsersResponse = {
  users: [
    { id: ANA, email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
    { id: BETO, email: 'beto@acme.test', displayName: 'Beto', isActive: true, roleKey: 'manager', roleLabel: 'Gerente', createdAt: AT },
    { id: CARLA, email: 'carla@acme.test', displayName: 'Carla', isActive: false, createdAt: AT },
    { id: DANI, email: 'dani@acme.test', displayName: 'Dani', isActive: true, createdAt: AT },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Call = { method: string; id: string; body?: unknown };
let rows: Assignment[];
let groups: unknown[];
let groupRows: Assignment[];
let calls: Call[];
let listFails: boolean;
let failFor: Set<string>;
let confirmSpy: { mockRestore: () => void; mock: { calls: unknown[] } };

beforeEach(() => {
  rows = [{ userId: BETO, email: 'beto@acme.test', displayName: 'Beto', grantedAt: AT }];
  calls = [];
  groups = [];
  groupRows = [];
  listFails = false;
  failFor = new Set();
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const m = /^\/api\/setup\/users\/([^/]+)\/permission-sets\/sales$/.exec(url);
      if (m) {
        const id = decodeURIComponent(m[1]);
        const method = init?.method ?? 'GET';
        calls.push({ method, id, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (failFor.has(id)) return json({ message: 'No se pudo.' }, 500);
        const user = users.users.find((u) => u.id === id)!;
        if (method === 'POST') {
          const body = init?.body ? (JSON.parse(String(init.body)) as { expirationDate?: string }) : {};
          rows.push({ userId: id, email: user.email, displayName: user.displayName, grantedAt: AT, ...body });
        }
        if (method === 'DELETE') rows = rows.filter((r) => r.userId !== id);
        return new Response(null, { status: 204 });
      }
      if (url === '/api/setup/users') return json(users);
      if (url === '/api/setup/permission-set-groups') return json({ groups });
      if (url === '/api/setup/permission-set-groups/sellers/assignments') return json({ assignments: groupRows });
      if (url === '/api/setup/permission-sets/sales/assignments') {
        return listFails ? json({ message: 'sin red' }, 500) : json({ assignments: rows });
      }
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      if (url === '/api/setup/vantios/actions') return json({ message: 'no' }, 403);
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  confirmSpy.mockRestore();
});

async function renderPane() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PermissionSetDetail
          set={{ ...aSet, description: null }}
          onSetUpdated={() => {}}
          onClone={() => {}}
          onDelete={() => {}}
          pane={{ id: 'assignments' }}
        />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByText('beto@acme.test');
}
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
const quitar = (name: string) => {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: /^Acciones de/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));
};
/** «Asignar personas»: tick each name and confirm with the button of the window. */
async function assign(...names: string[]) {
  fireEvent.click(screen.getByRole('button', { name: 'Asignar personas' }));
  const dialog = within(await screen.findByRole('dialog'));
  for (const name of names) fireEvent.click(dialog.getByRole('checkbox', { name }));
  fireEvent.click(dialog.getByRole('button', { name: /^Asignar( \(\d+\))?$/ }));
}

describe('«Personas» tab', () => {
  it('shows who has the set with their email and how they have it, without the removed Perfil column', async () => {
    await renderPane();
    expect(screen.getByRole('columnheader', { name: /Persona/ })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Lo tiene por' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Perfil' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Usuario' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /ingreso/ })).toBeNull();
    expect(rowOf('Beto').textContent).toContain('Asignado a la persona');
    expect(screen.queryByText('ana@acme.test')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Personas', selected: true })).toBeTruthy();
  });

  it('says who has it through a group, and removes nothing from here for them', async () => {
    groups = [
      { id: 'g1', key: 'sellers', label: 'Ventas Norte', componentSets: [{ id: aSet.id, key: 'sales', label: 'Ventas' }], createdAt: AT, updatedAt: AT },
    ];
    groupRows = [{ userId: ANA, email: 'ana@acme.test', displayName: 'Ana', grantedAt: AT }];
    await renderPane();
    expect(rowOf('Ana').textContent).toContain('Grupo «Ventas Norte»');
    expect(within(rowOf('Ana')).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(rowOf('Ana')).getByRole('button', { name: /^Acciones de/ }));
    expect(screen.queryByRole('menuitem', { name: 'Quitar' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Ver el grupo «Ventas Norte»' })).toBeTruthy();
  });

  it('finds users by email or name', async () => {
    await renderPane();
    const search = screen.getByPlaceholderText('Buscar una persona');
    fireEvent.change(search, { target: { value: 'BETO@acme' } });
    expect(screen.getByText('beto@acme.test')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nobody@' } });
    expect(screen.queryByText('beto@acme.test')).toBeNull();
  });

  it('assigns at once, says so, and shows the person as assigned', async () => {
    await renderPane();
    await assign('Ana');
    expect(await screen.findByText('Le asignaste «Ventas» a Ana.')).toBeTruthy();
    expect(calls).toEqual([{ method: 'POST', id: ANA, body: {} }]);
    await waitFor(() => expect(rowOf('Ana').textContent).toContain('Asignado a la persona'));
    // Not part of the draft: the save bar never appears for this.
    expect(screen.queryByRole('region', { name: 'Cambios sin guardar' })).toBeNull();
  });

  it('offers only active people without the set, with no expiration field, and sends no expiration', async () => {
    await renderPane();
    fireEvent.click(screen.getByRole('button', { name: 'Asignar personas' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['Ana', 'Dani']);
    expect(screen.queryByLabelText(/Vence/)).toBeNull();
    expect(screen.queryByText(/vencimiento/i)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }));
    expect(calls).toHaveLength(0);
    await assign('Ana');
    expect(await screen.findByText('Le asignaste «Ventas» a Ana.')).toBeTruthy();
    expect(calls[0].body).toEqual({});
  });

  it('a failed assignment says it failed and changes nothing', async () => {
    failFor.add(ANA);
    await renderPane();
    await assign('Ana');
    expect(await screen.findByText('Ocurrió un error en el servidor. Intentá de nuevo.')).toBeTruthy();
    expect(screen.queryByText(/Le asignaste/)).toBeNull();
    expect(screen.queryByText('ana@acme.test')).toBeNull();
  });

  it('when only the refresh fails, the change is still reported as done, with its own notice', async () => {
    await renderPane();
    listFails = true;
    await assign('Ana');
    expect(await screen.findByText('Le asignaste «Ventas» a Ana.')).toBeTruthy();
    expect(await screen.findByText('No pudimos actualizar la lista.')).toBeTruthy();
    expect(screen.queryByText(/No se pudo asignar/)).toBeNull();
  });

  it('removes one person after a confirmation dialog, never window.confirm', async () => {
    await renderPane();
    quitar('Beto');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/¿Querés quitarle «Ventas» a Beto\?/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(calls).toHaveLength(0);
    quitar('Beto');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Le quitaste «Ventas» a Beto.')).toBeTruthy();
    expect(calls).toEqual([{ method: 'DELETE', id: BETO }]);
    expect(confirmSpy.mock.calls).toHaveLength(0);
  });

  it('assigning several shows the failures', async () => {
    failFor.add(DANI);
    await renderPane();
    await assign('Ana', 'Dani');
    expect(await screen.findByText('Se asignó a 1 de 2.')).toBeTruthy();
    expect(screen.getByText('Falló con: Dani.')).toBeTruthy();
    expect(confirmSpy.mock.calls).toHaveLength(0);
  });

  it('a bulk action that throws unexpectedly shows an error instead of an unhandled rejection', async () => {
    rows = [...rows, { userId: DANI, email: 'dani@acme.test', displayName: 'Dani', grantedAt: AT }];
    await renderPane();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Beto' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Dani' }));
    fireEvent.click(screen.getByRole('button', { name: /^Quitar seleccionadas/ }));
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'DELETE') throw new Error('red caída');
      return original(url, init);
    });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Se quitó a 0 de 2.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/seleccionadas?$/)).toBeNull());
  });

  it('clears the selection when a filter changes, so nothing is acted on unseen', async () => {
    await renderPane();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Beto' }));
    expect(screen.getAllByText(/1 seleccionada/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'active' } });
    expect(screen.queryByText(/seleccionadas?$/)).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'Seleccionar Beto' }) as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Seleccionar Beto' }));
    fireEvent.change(screen.getByPlaceholderText('Buscar una persona'), { target: { value: 'b' } });
    expect(screen.queryByText(/seleccionadas?$/)).toBeNull();
  });
});
