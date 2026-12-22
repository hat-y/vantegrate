// @vitest-environment jsdom
// Group of permission sets (T6 · S4, S10): the tabs «Resumen» («Qué puede hacer», «Datos del grupo», «Al
// entrar se abre»), «Conjuntos y excepciones» and «Personas», edited as one draft with a single save bar.
// Only HTTP is mocked; everything is read from the rendered screen.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AssignmentsResponse, Group, MutingSet, PermissionSet, UsersResponse } from '@vantegrate/api-types';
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

import { PermissionSetGroupDetail } from '../PermissionSetGroupDetail';
import type { PermissionSetGroupDto } from '../../permissions/types';
import { resultItems, section } from './groupDetailScreen';

const AT = '2026-01-01T00:00:00.000Z';
const ANA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const BETO = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a20';
const CARLA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a21';
const sales: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Ventas',
  grants: ['orders:read', 'orders:delete', 'customers:read'],
  createdAt: AT,
  updatedAt: AT,
};
// A set of the tenant that is NOT part of the group.
const billing: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a15',
  key: 'billing',
  label: 'Facturación',
  grants: ['invoices:read', 'invoices:delete', 'orders:read'],
  createdAt: AT,
  updatedAt: AT,
};
const baseGroup: Group = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'team',
  label: 'Equipo',
  componentSets: [{ id: sales.id, key: 'sales', label: 'Ventas' }],
  createdAt: AT,
  updatedAt: AT,
};
const aMuting: MutingSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13',
  key: 'team-muting',
  label: 'Sin borrado de pedidos',
  permissionSetGroupId: baseGroup.id,
  permissionSetGroupKey: 'team',
  mutes: ['orders:delete'],
  createdAt: AT,
  updatedAt: AT,
};
const users: UsersResponse = {
  users: [
    { id: ANA, email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
    { id: BETO, email: 'beto@acme.test', displayName: 'Beto', isActive: true, createdAt: AT },
    { id: CARLA, email: 'carla@acme.test', displayName: 'Carla', isActive: true, createdAt: AT },
  ],
};
const catalog = {
  objects: [
    { resource: 'orders', label: 'Pedidos', apiName: 'Order', isSystem: true },
    { resource: 'customers', label: 'Clientes', apiName: 'Customer', isSystem: true },
    { resource: 'invoices', label: 'Facturas', apiName: 'Invoice', isSystem: true },
  ],
  fields: [],
};

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let muting: MutingSet | null;
let assigned: string[];
let group: Group;
let failNext: Set<string>;
let listFails: boolean;
let putReply: (() => Response) | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  muting = aMuting;
  assigned = [BETO];
  group = baseGroup;
  failNext = new Set();
  listFails = false;
  putReply = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      const key = `${method} ${url}`;
      if (failNext.has(key)) return json({ message: 'No se pudo.', code: 'BOOM' }, 500);
      if (url === '/api/setup/navigation') {
        return json({
          apps: [
            { slug: 'sellium', label: 'Sellium', sortOrder: 1, isActive: true, tabs: [] },
            { slug: 'arconte', label: 'Arconte', sortOrder: 2, isActive: true, tabs: [] },
          ],
        });
      }
      if (url === '/api/setup/object-catalog') return json(catalog);
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      if (url === '/api/setup/vantios/actions') return json({ message: 'no' }, 403);
      if (url === '/api/setup/permission-sets') return json([sales, billing]);
      if (url === '/api/setup/permission-set-groups/team' && method === 'PUT') {
        if (putReply) return putReply();
        const b = body as { label?: string; description?: string | null; defaultAppSlug?: string | null };
        group = {
          ...group,
          label: b.label ?? group.label,
          ...(b.defaultAppSlug !== undefined ? { defaultAppSlug: b.defaultAppSlug ?? undefined } : {}),
        };
        return json(group);
      }
      if (url === '/api/setup/permission-set-groups/team/components') {
        const setKey = (body as { setKey: string }).setKey;
        const all = [sales, billing];
        group =
          method === 'POST'
            ? {
                ...group,
                componentSets: [
                  ...group.componentSets,
                  { id: all.find((s) => s.key === setKey)!.id, key: setKey, label: all.find((s) => s.key === setKey)!.label },
                ],
              }
            : { ...group, componentSets: group.componentSets.filter((c) => c.key !== setKey) };
        return json(group);
      }
      if (url === '/api/setup/users') return json(users);
      if (url === '/api/setup/permission-set-groups/team/assignments') {
        if (listFails) return json({ message: 'sin red' }, 500);
        const out: AssignmentsResponse = {
          assignments: assigned.map((id) => {
            const u = users.users.find((x) => x.id === id)!;
            return { userId: id, email: u.email, displayName: u.displayName, grantedAt: AT };
          }),
        };
        return json(out);
      }
      const m = /^\/api\/setup\/users\/([^/]+)\/permission-set-groups\/team$/.exec(url);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (method === 'POST') assigned = [...assigned, id];
        if (method === 'DELETE') assigned = assigned.filter((x) => x !== id);
        return new Response(null, { status: 204 });
      }
      if (url === '/api/setup/muting-permission-sets' && method === 'POST') {
        const b = body as { key: string; label: string; mutes: string[] };
        muting = { ...aMuting, key: b.key, label: b.label, mutes: b.mutes };
        return json(muting, 201);
      }
      if (url.startsWith('/api/setup/muting-permission-sets/')) {
        if (!muting) return json({ message: 'nope', code: 'MUTING_SET_NOT_FOUND' }, 404);
        if (method === 'PUT') {
          const b = body as { label?: string; mutes?: string[] };
          muting = { ...muting, label: b.label ?? muting.label, mutes: b.mutes ?? muting.mutes };
          return json(muting);
        }
        if (method === 'DELETE') {
          muting = null;
          return new Response(null, { status: 204 });
        }
        return json(muting);
      }
      return json({ message: `unexpected ${method} ${url}` }, 500);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDetail(
  g: PermissionSetGroupDto,
  extra: Partial<React.ComponentProps<typeof PermissionSetGroupDetail>> = {},
) {
  const onGroupUpdated = vi.fn();
  const onDelete = vi.fn();
  const confirm = vi.spyOn(window, 'confirm');
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PermissionSetGroupDetail
          group={g}
          onGroupUpdated={onGroupUpdated}
          onClone={() => {}}
          onDelete={onDelete}
          {...extra}
        />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  return { onGroupUpdated, onDelete, confirm };
}

const withMuting = { ...baseGroup, description: null, mutingSetKey: 'team-muting' } as PermissionSetGroupDto;
const withoutMuting = { ...baseGroup, description: null } as PermissionSetGroupDto;
const writes = () => calls.filter((c) => c.method !== 'GET');
/** Waits until a line of «Qué puede hacer» reads like `re`. */
const line = (re: RegExp) => waitFor(() => expect(resultItems().some((t) => re.test(t))).toBe(true));
const saveBar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });

/** The detail finished loading the sets, the exception and the catalogue. */
async function ready() {
  await waitFor(() => expect(resultItems().length).toBeGreaterThan(0));
  await waitFor(() => expect(within(section('Conjuntos incluidos')).getByRole('combobox')).toBeTruthy());
}

describe('group detail: header and copy (S10)', () => {
  it('shows the crumbs /setup › Personas y acceso › Grupos de conjuntos › group, and «Modificado por»', async () => {
    renderDetail({ ...withMuting, lastModifiedBy: 'Lucía', updatedAt: AT } as PermissionSetGroupDto);
    const crumbs = screen.getByRole('navigation', { name: 'Migas' });
    expect(crumbs.textContent).toBe('Configuración/Personas y acceso/Grupos de conjuntos/Equipo');
    expect(within(crumbs).getByRole('link', { name: 'Configuración' }).getAttribute('href')).toBe('/setup');
    expect(within(crumbs).getByRole('link', { name: 'Grupos de conjuntos' }).getAttribute('href')).toBe(
      '/setup/administracion/permission-set-groups',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Equipo' })).toBeTruthy();
    expect(screen.getByText(/Modificado por Lucía/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Last Modified By');
  });

  it('has the tabs of a set, every S10 section in its tab, and never says silenciador / silenciado / muting', async () => {
    renderDetail(withMuting);
    await ready();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Resumen', 'Conjuntos y excepciones', 'Personas']);
    for (const name of ['Conjuntos incluidos', 'Excepciones', 'Qué puede hacer', 'Datos del grupo', 'Al entrar se abre', 'Personas']) {
      expect(section(name)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/silenci|muting/i);
    }
    section('Al entrar se abre');
    expect(screen.getByText('Vale para todas las personas del grupo.')).toBeTruthy();
  });

  it('marks the tab that holds unsaved changes and names the sections in the save bar', async () => {
    renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    expect(screen.getByRole('tab', { name: 'Conjuntos y excepciones, con cambios sin guardar' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Resumen' })).toBeTruthy();
    expect(saveBar()?.textContent).toContain('En Excepciones.');
  });

  it('opens on the tab of the link and reports the tab that is chosen', async () => {
    const onPaneChange = vi.fn();
    renderDetail(withMuting, { pane: { id: 'assignments' }, onPaneChange });
    expect(screen.getByRole('tab', { name: 'Personas', selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Conjuntos y excepciones' }));
    expect(onPaneChange).toHaveBeenLastCalledWith({ id: 'components' });
  });
});

describe('group detail: «Qué puede hacer» = included sets minus exceptions', () => {
  it('reads what the union gives and, apart, what the exception takes away', async () => {
    renderDetail(withMuting);
    await ready();
    const items = resultItems();
    expect(items.some((t) => t.startsWith('Pedidos · ver') && !t.includes('eliminar'))).toBe(true);
    expect(items.some((t) => t.startsWith('Clientes · ver'))).toBe(true);
    const cut = items.find((t) => t.includes('No pueden eliminar pedidos'));
    expect(cut).toContain('por la excepción «Sin borrado de pedidos»');
  });

  it('without exceptions the group can do everything its sets give, and nothing is cut', async () => {
    muting = null;
    renderDetail(withoutMuting);
    await line(/Pedidos · ver, eliminar/);
    expect(document.body.textContent).not.toContain('No pueden');
  });

  it('the result follows the draft: taking an exception away gives the permission back before saving', async () => {
    renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    await line(/Pedidos · ver, eliminar/);
    expect(document.body.textContent).not.toContain('No pueden eliminar pedidos');
    expect(saveBar()).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  it('removing an included set drops what only that set gave', async () => {
    group = { ...baseGroup, componentSets: [...baseGroup.componentSets, { id: billing.id, key: 'billing', label: 'Facturación' }] };
    muting = null;
    renderDetail(group as PermissionSetGroupDto);
    await line(/Facturas · ver, eliminar/);
    fireEvent.click(within(section('Conjuntos incluidos')).getByRole('button', { name: 'Quitar «Facturación» del grupo' }));
    await waitFor(() => expect(resultItems().some((t) => /Facturas/.test(t))).toBe(false));
    expect(resultItems().some((t) => /Clientes · ver/.test(t))).toBe(true);
  });
});

describe('group detail: «Excepciones» and one save bar', () => {
  it('offers only what the included sets give, written as phrases', async () => {
    renderDetail(withMuting);
    await ready();
    const select = (await within(section('Excepciones')).findByLabelText('Permiso que quitan')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text).sort()).toEqual(['Ver clientes', 'Ver pedidos']);
  });

  it('adds an exception to the draft and saves it with a single PUT on the existing exception', async () => {
    renderDetail(withMuting);
    await ready();
    const exceptions = section('Excepciones');
    fireEvent.change(await within(exceptions).findByLabelText('Permiso que quitan'), { target: { value: 'customers:read' } });
    fireEvent.click(within(exceptions).getByRole('button', { name: 'Agregar excepción' }));
    expect(resultItems().some((t) => t.includes('No pueden ver clientes'))).toBe(true);
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Guardaste los cambios de «Equipo».')).toBeTruthy();
    expect(writes()).toEqual([
      {
        method: 'PUT',
        url: '/api/setup/muting-permission-sets/team-muting',
        body: { label: 'Sin borrado de pedidos', description: null, mutes: ['customers:read', 'orders:delete'] },
      },
    ]);
    await waitFor(() => expect(saveBar()).toBeNull());
  });

  it('creates the exception of a group without one, named for the group, and links it', async () => {
    muting = null;
    const { onGroupUpdated } = renderDetail(withoutMuting);
    await line(/Pedidos · ver, eliminar/);
    const exceptions = section('Excepciones');
    expect(within(exceptions).getByText('Este grupo no tiene excepciones.')).toBeTruthy();
    fireEvent.change(await within(exceptions).findByLabelText('Permiso que quitan'), { target: { value: 'orders:delete' } });
    fireEvent.click(within(exceptions).getByRole('button', { name: 'Agregar excepción' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'POST',
      url: '/api/setup/muting-permission-sets',
      body: { key: 'team-muting', label: 'Excepción de Equipo', permissionSetGroupKey: 'team', mutes: ['orders:delete'] },
    });
    await waitFor(() =>
      expect(onGroupUpdated).toHaveBeenCalledWith(expect.objectContaining({ key: 'team', mutingSetKey: 'team-muting' })),
    );
  });

  it('removing the last exception deletes the exception set and clears the link', async () => {
    const { onGroupUpdated } = renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ method: 'DELETE', url: '/api/setup/muting-permission-sets/team-muting', body: undefined });
    await waitFor(() => expect(onGroupUpdated).toHaveBeenCalledWith(expect.objectContaining({ mutingSetKey: null })));
  });

  it('adds an included set and saves it through the components route; the new set feeds the result', async () => {
    muting = null;
    renderDetail(withoutMuting);
    await line(/Pedidos · ver, eliminar/);
    const included = section('Conjuntos incluidos');
    const pick = (await within(included).findByLabelText('Conjunto para agregar')) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.text)).toEqual(['Facturación']);
    fireEvent.click(within(included).getByRole('button', { name: 'Agregar conjunto' }));
    await line(/Facturas · ver, eliminar/);
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'POST',
      url: '/api/setup/permission-set-groups/team/components',
      body: { setKey: 'billing' },
    });
  });

  it('keeps the draft and offers «Reintentar» when saving fails', async () => {
    renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    failNext.add('DELETE /api/setup/muting-permission-sets/team-muting');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No se pudo guardar. Reintentá.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
    expect(saveBar()).toBeTruthy();
    expect(screen.queryByText(/Guardaste los cambios/)).toBeNull();
    failNext.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Guardaste los cambios de «Equipo».')).toBeTruthy();
  });

  it('«Descartar» goes back to what is saved and sends nothing', async () => {
    renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(saveBar()).toBeNull());
    expect(resultItems().some((t) => t.includes('No pueden eliminar pedidos'))).toBe(true);
    expect(writes()).toHaveLength(0);
  });
});

describe('group detail: «Al entrar se abre» (S10)', () => {
  const edit = async () => {
    const select = (await screen.findByLabelText('Aplicación inicial')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Arconte' });
    return select;
  };

  it('shows the saved app and saves the chosen one through the single bar', async () => {
    renderDetail({ ...withoutMuting, defaultAppSlug: 'arconte' } as PermissionSetGroupDto);
    const select = await edit();
    expect(select.value).toBe('arconte');
    fireEvent.change(select, { target: { value: 'sellium' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'PUT',
      url: '/api/setup/permission-set-groups/team',
      body: { defaultAppSlug: 'sellium' },
    });
  });

  it('choosing «Ninguna» clears the app with an explicit null', async () => {
    renderDetail({ ...withoutMuting, defaultAppSlug: 'arconte' } as PermissionSetGroupDto);
    const select = await edit();
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ defaultAppSlug: null });
  });

  it('shows the 400 pointer error under the field and keeps the draft', async () => {
    putReply = () =>
      json(
        {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'La solicitud no es válida.',
          errors: [{ pointer: '/defaultAppSlug', detail: 'La aplicación «no-existe» no existe en esta empresa' }],
        },
        400,
      );
    renderDetail(withoutMuting);
    const select = await edit();
    fireEvent.change(select, { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    const alert = await screen.findByText('La aplicación «no-existe» no existe en esta empresa');
    expect(select.getAttribute('aria-describedby')).toContain(alert.id);
    expect(saveBar()).toBeTruthy();
    expect(screen.queryByText(/Guardaste los cambios/)).toBeNull();
  });

  it('edits the name from «Datos del grupo» in the same bar', async () => {
    renderDetail(withoutMuting);
    fireEvent.change(await screen.findByLabelText('Nombre'), { target: { value: 'Equipo comercial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ label: 'Equipo comercial', description: null });
  });
});

describe('group detail: «Personas»', () => {
  const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });

  it('counts the people of the group under the list', async () => {
    renderDetail(withMuting);
    section('Personas');
    expect(await screen.findByText('beto@acme.test')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('3 de 3 personas · 1 asignada');
  });

  it('assigns without an expiration field and sends no expiration', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    expect(screen.queryByLabelText(/Vence/)).toBeNull();
    fireEvent.click(within(rowOf('Ana')).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByText('Le asignaste «Equipo» a Ana.')).toBeTruthy();
    expect(screen.queryByText(/Vence el/)).toBeNull();
    expect(writes()).toEqual([
      { method: 'POST', url: `/api/setup/users/${ANA}/permission-set-groups/team`, body: {} },
    ]);
    await screen.findByText('3 de 3 personas · 2 asignadas');
  });

  it('removes through a ConfirmDialog, never window.confirm', async () => {
    const { confirm } = renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    fireEvent.click(within(rowOf('Beto')).getByRole('button', { name: 'Quitar' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Beto');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(rowOf('Beto')).getByRole('button', { name: 'Quitar' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText('Le quitaste «Equipo» a Beto.')).toBeTruthy();
    expect(writes()).toEqual([{ method: 'DELETE', url: `/api/setup/users/${BETO}/permission-set-groups/team`, body: undefined }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a done change is not reported as failed when only the list refresh fails', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    listFails = true;
    fireEvent.click(within(rowOf('Ana')).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByText('Le asignaste «Equipo» a Ana.')).toBeTruthy();
    expect(await screen.findByText('No pudimos actualizar la lista.')).toBeTruthy();
    expect(screen.queryByText('No se pudo asignar a Ana.')).toBeNull();
  });

  it('bulk assignment asks first, shows the failures and resets the selection', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    fireEvent.click(screen.getByLabelText('Seleccionar Ana'));
    fireEvent.click(screen.getByLabelText('Seleccionar Carla'));
    fireEvent.click(screen.getByRole('button', { name: /Asignar seleccionadas/ }));
    const dialog = await screen.findByRole('dialog');
    failNext.add(`POST /api/setup/users/${CARLA}/permission-set-groups/team`);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByText('Se asignó a 1 de 2.')).toBeTruthy();
    expect(screen.getByText('Falló con: Carla.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/seleccionadas$/)).toBeNull());
    expect((screen.getByLabelText('Seleccionar Carla') as HTMLInputElement).checked).toBe(false);
  });

  it('a filter change clears the selection', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    fireEvent.click(screen.getByLabelText('Seleccionar Ana'));
    expect(screen.getByText('1 seleccionada')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Asignación'), { target: { value: 'assigned' } });
    expect(screen.queryByText('1 seleccionada')).toBeNull();
  });
});

describe('group detail: header actions', () => {
  it('«Eliminar» asks the page to delete and sends nothing itself', async () => {
    const { onDelete } = renderDetail(withMuting);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(writes()).toHaveLength(0);
  });
});
