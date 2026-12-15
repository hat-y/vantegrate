// @vitest-environment jsdom
// Group of permission sets (T6 · S4): the save is several requests; a failure in the middle must
// never give back what an exception silenced, a retry repeats only what is missing, and the load
// errors / exception keys are handled. Only HTTP is mocked; everything is read from the screen.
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
/** Replies that win over the default server, by `METHOD url` (return null to fall through). */
let override: Map<string, () => Response | null>;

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
  override = new Map();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      const key = `${method} ${url}`;
      const forced = override.get(key)?.();
      if (forced) return forced;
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
const section = (name: string | RegExp) => screen.getByRole('region', { name });
const resultItems = () => within(section('Qué pueden hacer')).getAllByRole('listitem').map((li) => li.textContent ?? '');
const saveBar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });

/** The detail finished loading the sets, the exception and the catalogue. */
async function ready() {
  await waitFor(() => expect(resultItems().length).toBeGreaterThan(0));
  await waitFor(() => expect(within(section('Conjuntos incluidos')).getByRole('combobox')).toBeTruthy());
}


const save = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
const conflict = (code: string, status = 409) => () => json({ message: 'No.', code }, status);
const COMPONENTS = '/api/setup/permission-set-groups/team/components';
const MUTING_PUT = 'PUT /api/setup/muting-permission-sets/team-muting';

/** The group has `sales` and `billing`; the exception takes away `orders:delete` (sales and billing give it). */
const withBilling = (): PermissionSetGroupDto => {
  group = {
    ...baseGroup,
    componentSets: [...baseGroup.componentSets, { id: billing.id, key: 'billing', label: 'Facturación' }],
    mutingSetKey: 'team-muting',
  } as Group;
  return { ...group, description: null } as PermissionSetGroupDto;
};
const removeSet = (label: string) => fireEvent.click(screen.getByRole('button', { name: `Quitar «${label}» del grupo` }));
const addSet = (label: string) => {
  const inc = section('Conjuntos incluidos');
  const select = within(inc).getByLabelText('Conjunto para agregar') as HTMLSelectElement;
  const opt = [...select.options].find((o) => o.text === label)!;
  fireEvent.change(select, { target: { value: opt.value } });
  fireEvent.click(within(inc).getByRole('button', { name: 'Agregar conjunto' }));
};

describe('save order: sets first, exception later (a failure never gives silenced permissions back)', () => {
  it('removing a set together with its exception: if taking the set out fails, no exception was touched; retry completes', async () => {
    // `invoices:delete` comes only from billing and is silenced by the exception.
    muting = { ...aMuting, mutes: ['orders:delete', 'invoices:delete'] };
    renderDetail(withBilling());
    await ready();
    removeSet('Facturación');
    override.set(`DELETE ${COMPONENTS}`, conflict('CONFLICT'));
    save();
    expect(await screen.findByText('No se pudo guardar. Reintentá.')).toBeTruthy();
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual([`DELETE ${COMPONENTS}`]);
    expect(muting.mutes).toEqual(['orders:delete', 'invoices:delete']);
    expect(screen.getByText(/No se guardó nada todavía/)).toBeTruthy();

    override.clear();
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Guardaste los cambios de «Equipo».', {}, { timeout: 5000 })).toBeTruthy();
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual([`DELETE ${COMPONENTS}`, MUTING_PUT]);
    expect(writes()[1]!.body).toMatchObject({ mutes: ['orders:delete'] });
    await waitFor(() => expect(saveBar()).toBeNull());
  });

  it('removing a set, touching the exceptions and adding the set back restores its exceptions', async () => {
    muting = { ...aMuting, mutes: ['orders:delete', 'invoices:delete'] };
    renderDetail(withBilling());
    await ready();
    removeSet('Facturación');
    // The exception on invoices is gone from the screen with the set.
    expect(within(section('Excepciones')).queryByText('Eliminar facturas')).toBeNull();
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Quitar excepción «Eliminar pedidos»' }));
    fireEvent.change(within(section('Excepciones')).getByLabelText('Permiso que quitan'), { target: { value: 'customers:read' } });
    fireEvent.click(within(section('Excepciones')).getByRole('button', { name: 'Agregar excepción' }));
    addSet('Facturación');
    expect(within(section('Excepciones')).getByText('Eliminar facturas')).toBeTruthy();
    save();
    expect(await screen.findByText('Guardaste los cambios de «Equipo».', {}, { timeout: 5000 })).toBeTruthy();
    const puts = writes().filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect((puts[0]!.body as { mutes: string[] }).mutes).toEqual(['customers:read', 'invoices:delete']);
    expect(writes().some((c) => c.url === COMPONENTS)).toBe(false);
  });
});

describe('save retries only what is missing', () => {
  it('a second added set whose POST fails: retry sends only that POST', async () => {
    muting = null;
    const extra: PermissionSet = { ...billing, id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a99', key: 'support', label: 'Soporte', grants: ['customers:read'] };
    const sets = [sales, billing, extra];
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, i?: RequestInit) => {
      if (u === '/api/setup/permission-sets') { calls.push({ method: 'GET', url: u, body: undefined }); return json(sets); }
      if (u === COMPONENTS && i?.method === 'POST' && JSON.parse(String(i.body)).setKey === 'support') {
        calls.push({ method: 'POST', url: u, body: JSON.parse(String(i.body)) });
        if (failNext.has('support')) return json({ message: 'x', code: 'BOOM' }, 500);
        group = { ...group, componentSets: [...group.componentSets, { id: extra.id, key: 'support', label: 'Soporte' }] };
        return json(group);
      }
      return base(u, i);
    }));
    renderDetail(withoutMuting);
    await waitFor(() => expect(within(section('Conjuntos incluidos')).getByRole('combobox')).toBeTruthy());
    await waitFor(() => expect((within(section('Conjuntos incluidos')).getByLabelText('Conjunto para agregar') as HTMLSelectElement).options.length).toBe(2));
    addSet('Facturación');
    addSet('Soporte');
    failNext.add('support');
    save();
    expect(await screen.findByText('No se pudo guardar. Reintentá.')).toBeTruthy();
    expect(screen.getByText(/Ya se guardó: conjuntos agregados/)).toBeTruthy();
    expect(writes().map((c) => (c.body as { setKey: string }).setKey)).toEqual(['billing', 'support']);
    calls.length = 0;
    failNext.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Guardaste los cambios de «Equipo».', {}, { timeout: 5000 })).toBeTruthy();
    expect(writes().map((c) => ({ m: c.method, b: c.body }))).toEqual([{ m: 'POST', b: { setKey: 'support' } }]);
  });

  it('the final group PUT fails: retry sends only the PUT', async () => {
    renderDetail(withMuting);
    await ready();
    removeSet('Ventas'); // keeps one request per kind: components DELETE, exception, group PUT
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Equipo 2' } });
    putReply = () => json({ message: 'x', code: 'BOOM' }, 500);
    save();
    expect(await screen.findByText('No se pudo guardar. Reintentá.')).toBeTruthy();
    expect(screen.getByText(/Ya se guardó: conjuntos quitados/)).toBeTruthy();
    putReply = null;
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Guardaste los cambios de «Equipo 2».', {}, { timeout: 5000 })).toBeTruthy();
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual(['PUT /api/setup/permission-set-groups/team']);
  });

  it('opening and saving without changes sends nothing', async () => {
    renderDetail(withMuting);
    await ready();
    expect(saveBar()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(writes()).toHaveLength(0);
  });
});

describe('load errors block blind edits', () => {
  it('without the sets loaded, sets cannot be removed and exceptions cannot be edited; says why', async () => {
    override.set('GET /api/setup/permission-sets', () => json({ message: 'no' }, 500));
    renderDetail(withMuting);
    expect(await screen.findByText(/No se pueden quitar conjuntos porque no se pudieron cargar los conjuntos de permisos/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Quitar «Ventas» del grupo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(section('Excepciones')).getByRole('alert').textContent).toContain('no se pueden editar las excepciones');
    expect(within(section('Excepciones')).queryByRole('button', { name: /Quitar excepción/ })).toBeNull();
    expect(saveBar()).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it('without the exception loaded, sets cannot be removed; says why', async () => {
    override.set('GET /api/setup/muting-permission-sets/team-muting', () => json({ message: 'no' }, 500));
    renderDetail(withMuting);
    expect(await screen.findByText(/No se pueden quitar conjuntos porque no se pudieron cargar las excepciones del grupo/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Quitar «Ventas» del grupo' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(section('Excepciones')).getByRole('alert').textContent).toContain('No se pudieron cargar las excepciones');
    expect(writes()).toHaveLength(0);
  });
});

describe('creating the exception: key rules', () => {
  const addException = async () => {
    await waitFor(() => expect(resultItems().length).toBeGreaterThan(0));
    const ex = section('Excepciones');
    fireEvent.change(await within(ex).findByLabelText('Permiso que quitan'), { target: { value: 'orders:delete' } });
    fireEvent.click(within(ex).getByRole('button', { name: 'Agregar excepción' }));
  };
  const POST = 'POST /api/setup/muting-permission-sets';

  it('a taken key: tries the next valid key and the exception is created', async () => {
    muting = null;
    let first = true;
    override.set(POST, () => {
      if (!first) return null;
      first = false;
      return conflict('DUPLICATE_MUTING_SET')();
    });
    const { onGroupUpdated } = renderDetail(withoutMuting);
    await addException();
    save();
    expect(await screen.findByText('Guardaste los cambios de «Equipo».', {}, { timeout: 5000 })).toBeTruthy();
    expect(writes().map((c) => (c.body as { key: string }).key)).toEqual(['team-muting', 'team-muting-2']);
    expect(onGroupUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ mutingSetKey: 'team-muting-2' }));
  });

  it('every key taken: a specific message, nothing lost', async () => {
    muting = null;
    override.set(POST, conflict('DUPLICATE_MUTING_SET'));
    renderDetail(withoutMuting);
    await addException();
    save();
    expect(await screen.findByText(/No se pudo crear la excepción: ya existe otra con un identificador parecido/)).toBeTruthy();
    expect(saveBar()).toBeTruthy();
  });

  it('a group key of 63 characters gets a key of at most 63 characters, valid for the backend', async () => {
    muting = null;
    const longKey = `grupo-${'a'.repeat(57)}`;
    expect(longKey).toHaveLength(63);
    const long = { ...baseGroup, key: longKey, description: null } as PermissionSetGroupDto;
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (u: string, i?: RequestInit) => {
      if (u.includes(longKey)) return u.endsWith('/assignments') ? json({ assignments: [] }) : json({ message: 'x' }, 500);
      return base(u, i);
    }));
    renderDetail(long);
    await addException();
    save();
    await waitFor(() => expect(writes().length).toBeGreaterThan(0));
    const key = (writes()[0]!.body as { key: string }).key;
    expect(key.length).toBeLessThanOrEqual(63);
    expect(key).toMatch(/^[a-z][a-z0-9_-]{0,62}$/);
    expect(key.endsWith('-muting')).toBe(true);
  });

  it('a 400 on the key and «group already has one» each get their own message', async () => {
    muting = null;
    override.set(POST, () => json({ message: 'bad', code: 'VALIDATION_ERROR', errors: [{ pointer: '/key', detail: 'key must be 1-63' }] }, 400));
    renderDetail(withoutMuting);
    await addException();
    save();
    expect(await screen.findByText(/el identificador del grupo no es válido para una excepción/)).toBeTruthy();
    cleanup();
    override.set(POST, conflict('GROUP_HAS_MUTING_SET'));
    renderDetail(withoutMuting);
    await addException();
    save();
    expect(await screen.findByText(/Este grupo ya tiene una excepción creada desde otro lado/)).toBeTruthy();
  });
});
