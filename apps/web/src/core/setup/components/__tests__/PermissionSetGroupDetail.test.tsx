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
import { addException, removeException, removeSet, resultItems, section } from './groupDetailScreen';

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
  await waitFor(() => expect(within(section('Conjuntos incluidos')).getByRole('button', { name: 'Agregar conjunto' })).toBeTruthy());
}

describe('group detail: header and copy (S10)', () => {
  it('shows the way back to the list of groups, and «Modificado por» in the window of the name', async () => {
    renderDetail({ ...withMuting, lastModifiedBy: 'Lucía', updatedAt: AT } as PermissionSetGroupDto);
    const crumbs = screen.getByRole('navigation', { name: 'Migas' });
    expect(crumbs.textContent).toBe('Grupos de conjuntos');
    expect(within(crumbs).getByRole('link', { name: 'Grupos de conjuntos' }).getAttribute('href')).toBe(
      '/setup/administracion/permission-set-groups',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Equipo' })).toBeTruthy();
    expect(screen.queryByText(/Modificado por/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Modificado por Lucía/)).toBeTruthy();
    expect(dialog.getByText('team')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Last Modified By');
  });

  it('has the tabs of a set, every S10 section in its tab, and never says silenciador / silenciado / muting', async () => {
    renderDetail(withMuting);
    await ready();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Resumen', 'Conjuntos', 'Personas']);
    for (const name of ['Conjuntos incluidos', 'Excepciones', 'Qué puede hacer', 'Datos del grupo', 'Personas']) {
      expect(section(name)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/silenci|muting/i);
    }
    const data = within(section('Datos del grupo'));
    expect(data.getByLabelText('Aplicación inicial')).toBeTruthy();
    expect(data.queryByRole('textbox')).toBeNull();
    expect(data.queryByText('Nombre interno')).toBeNull();
  });

  it('marks the tab that holds unsaved changes and names the sections in the save bar', async () => {
    renderDetail(withMuting);
    await ready();
    removeException('Eliminar pedidos');
    expect(screen.getByRole('tab', { name: 'Conjuntos, con cambios sin guardar' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Resumen' })).toBeTruthy();
    expect(saveBar()?.textContent).toContain('En Excepciones.');
  });

  it('opens on the tab of the link and reports the tab that is chosen', async () => {
    const onPaneChange = vi.fn();
    renderDetail(withMuting, { pane: { id: 'assignments' }, onPaneChange });
    expect(screen.getByRole('tab', { name: 'Personas', selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Conjuntos' }));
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
    removeException('Eliminar pedidos');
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
    removeSet('Facturación');
    await waitFor(() => expect(resultItems().some((t) => /Facturas/.test(t))).toBe(false));
    expect(resultItems().some((t) => /Clientes · ver/.test(t))).toBe(true);
  });
});

describe('group detail: «Excepciones» and one save bar', () => {
  it('offers only what the included sets give, written as phrases', async () => {
    renderDetail(withMuting);
    await ready();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Agregar excepción' }));
    const select = screen.getByLabelText('Qué le quitás') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text).sort()).toEqual(['Ver clientes', 'Ver pedidos']);
  });

  it('adds an exception to the draft and saves it with a single PUT on the existing exception', async () => {
    renderDetail(withMuting);
    await ready();
    addException('customers:read');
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
    addException('orders:delete');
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
    removeException('Eliminar pedidos');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ method: 'DELETE', url: '/api/setup/muting-permission-sets/team-muting', body: undefined });
    await waitFor(() => expect(onGroupUpdated).toHaveBeenCalledWith(expect.objectContaining({ mutingSetKey: null })));
  });

  it('adds an included set and saves it through the components route; the new set feeds the result', async () => {
    muting = null;
    renderDetail(withoutMuting);
    await line(/Pedidos · ver, eliminar/);
    fireEvent.click(within(section('Conjuntos incluidos')).getByRole('button', { name: 'Agregar conjunto' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Agregar conjunto' }));
    expect(dialog.getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['Facturación']);
    fireEvent.click(dialog.getByRole('button', { name: 'Agregar' }));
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
    removeException('Eliminar pedidos');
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
    removeException('Eliminar pedidos');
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

  it('edits the name in its own window and keeps the other changes pending', async () => {
    renderDetail(withoutMuting);
    const select = await screen.findByLabelText('Aplicación inicial');
    await within(select).findByRole('option', { name: 'Arconte' });
    fireEvent.change(select, { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Equipo comercial' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await screen.findByRole('heading', { level: 1, name: 'Equipo comercial' });
    expect(writes().map((w) => w.body)).toEqual([{ label: 'Equipo comercial', description: null }]);
    expect((screen.getByLabelText('Aplicación inicial') as HTMLSelectElement).value).toBe('arconte');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]?.body).toEqual({ defaultAppSlug: 'arconte' });
  });

  it('«Abrir» of an included set asks before leaving with unsaved changes', async () => {
    renderDetail(withMuting);
    await ready();
    removeException('Eliminar pedidos');
    section('Conjuntos incluidos');
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Ventas»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abrir' }));
    expect(await screen.findByRole('dialog', { name: 'Tenés cambios sin guardar' })).toBeTruthy();
  });

  it('the people of the group link to their page', async () => {
    renderDetail(withMuting);
    section('Personas');
    const link = await screen.findByRole('link', { name: 'Beto' });
    expect(link.getAttribute('href')).toBe(`/setup/administracion/users?usuario=${BETO}`);
  });
});

describe('group detail: «Personas»', () => {
  const assign = async (...names: string[]) => {
    fireEvent.click(screen.getByRole('button', { name: 'Asignar personas' }));
    const dialog = within(await screen.findByRole('dialog'));
    for (const name of names) fireEvent.click(dialog.getByRole('checkbox', { name }));
    fireEvent.click(dialog.getByRole('button', { name: /^Asignar/ }));
  };
  const remove = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Acciones de «${name}»` }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Quitar' }));
  };

  it('counts the people of the group under the list', async () => {
    renderDetail(withMuting);
    section('Personas');
    expect(await screen.findByText('beto@acme.test')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('1 de 1 persona');
    expect(screen.queryByText('Ana')).toBeNull();
  });

  it('assigns without an expiration field and sends no expiration', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    expect(screen.queryByLabelText(/Vence/)).toBeNull();
    await assign('Ana');
    expect(await screen.findByText('Le asignaste «Equipo» a Ana.')).toBeTruthy();
    expect(screen.queryByText(/Vence el/)).toBeNull();
    expect(writes()).toEqual([
      { method: 'POST', url: `/api/setup/users/${ANA}/permission-set-groups/team`, body: {} },
    ]);
    await screen.findByText('2 de 2 personas');
  });

  it('removes through a ConfirmDialog, never window.confirm', async () => {
    const { confirm } = renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    remove('Beto');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Beto');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(writes()).toHaveLength(0);
    remove('Beto');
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
    await assign('Ana');
    expect(await screen.findByText('Le asignaste «Equipo» a Ana.')).toBeTruthy();
    expect(await screen.findByText('No pudimos actualizar la lista.')).toBeTruthy();
    expect(screen.queryByText('No se pudo asignar a Ana.')).toBeNull();
  });

  it('assigns several together from the window and shows the failures', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    failNext.add(`POST /api/setup/users/${CARLA}/permission-set-groups/team`);
    await assign('Ana', 'Carla');
    expect(await screen.findByText('Se asignó a 1 de 2.')).toBeTruthy();
    expect(screen.getByText('Falló con: Carla.')).toBeTruthy();
    await screen.findByText('2 de 2 personas');
  });

  it('a filter change clears the selection', async () => {
    renderDetail(withMuting);
    section('Personas');
    await screen.findByText('beto@acme.test');
    fireEvent.click(screen.getByLabelText('Seleccionar Beto'));
    expect(screen.getByText('1 seleccionada')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'active' } });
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

describe('group detail: what an exception takes away is said as such', () => {
  it('lists it under «Qué no puede», and «Excepciones» names the set that allowed it', async () => {
    renderDetail(withMuting);
    const cannot = await screen.findByRole('region', { name: 'Qué no puede' });
    const line = within(cannot).getByText('Eliminar pedidos').closest('li')!;
    expect(line.textContent).toContain('Por la excepción de este grupo');
    const row = within(section('Excepciones')).getByRole('row', { name: /Eliminar pedidos/ });
    expect(within(row).getByText('Ventas')).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });
});
