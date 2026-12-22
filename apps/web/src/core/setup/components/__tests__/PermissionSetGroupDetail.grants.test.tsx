// @vitest-environment jsdom
// The screen of a group changes how it is shown, never what it grants: the requests each change sends,
// and that nothing but the edit is ever written. Only HTTP is mocked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Group, MutingSet, PermissionSet } from '@vantegrate/api-types';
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
import { addException, addSet, removeException, removeSet } from './groupDetailScreen';

const AT = '2026-01-01T00:00:00.000Z';
const set = (key: string, label: string, grants: string[], extra: Partial<PermissionSet> = {}): PermissionSet => ({
  id: `id-${key}`,
  key,
  label,
  grants,
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});
const sales = set('sales', 'Ventas', ['orders:read', 'orders:delete', 'customers:read']);
const billing = set('billing', 'Facturación', ['invoices:read', 'invoices:delete', 'orders:read']);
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
let pending: number;
let allSets: PermissionSet[];
let group: Group;
let muting: MutingSet | null;
let people: string[];
let tabs: object[];
let vantiosReply: { status: number; code: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const component = (s: PermissionSet) => ({ id: s.id, key: s.key, label: s.label });

function server(url: string, method: string, body: unknown): Response {
  if (url === '/api/setup/navigation') return json({ apps: [{ slug: 'sellium', label: 'Sellium', sortOrder: 1, isActive: true, tabs: [] }] });
  if (url === '/api/setup/object-catalog') return json(catalog);
  if (url === '/api/setup/tab-catalog') return json({ tabs });
  if (url === '/api/setup/vantios/actions') return json({ code: vantiosReply.code, message: 'no' }, vantiosReply.status);
  if (url === '/api/setup/permission-sets') return json(allSets);
  if (url === '/api/setup/users') {
    return json({ users: people.map((id) => ({ id, email: `${id}@acme.test`, displayName: id, isActive: true, createdAt: AT })) });
  }
  if (url === '/api/setup/permission-set-groups/team/assignments') {
    return json({ assignments: people.map((id) => ({ userId: id, email: `${id}@acme.test`, displayName: id, grantedAt: AT })) });
  }
  if (url === '/api/setup/permission-set-groups/team' && method === 'PUT') return json({ ...group, ...(body as object) });
  if (url === '/api/setup/permission-set-groups/team/components') {
    const { setKey } = body as { setKey: string };
    group = {
      ...group,
      componentSets:
        method === 'POST'
          ? [...group.componentSets, component(allSets.find((s) => s.key === setKey)!)]
          : group.componentSets.filter((c) => c.key !== setKey),
    };
    return json(group);
  }
  if (url === '/api/setup/muting-permission-sets' && method === 'POST') {
    muting = { ...aMuting([]), ...(body as object) };
    return json(muting, 201);
  }
  if (url === '/api/setup/muting-permission-sets/team-muting') {
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'PUT') muting = { ...muting!, ...(body as object) };
    return json(muting);
  }
  return json({ message: `unexpected ${method} ${url}` }, 500);
}

beforeEach(() => {
  calls = [];
  pending = 0;
  allSets = [sales, billing];
  people = ['ana'];
  tabs = [];
  vantiosReply = { status: 403, code: 'FORBIDDEN' };
  muting = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      pending += 1;
      await Promise.resolve();
      pending -= 1;
      return server(url, method, body);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function aMuting(mutes: string[]): MutingSet {
  return {
    id: 'id-muting',
    key: 'team-muting',
    label: 'Sin borrado',
    permissionSetGroupId: 'id-team',
    permissionSetGroupKey: 'team',
    mutes,
    createdAt: AT,
    updatedAt: AT,
  };
}

const writes = () => calls.filter((c) => c.method !== 'GET');
const saveBar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });
const openTab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));

async function open(input: { sets?: PermissionSet[]; mutes?: string[] } = {}) {
  const sets = input.sets ?? [sales];
  muting = input.mutes ? aMuting(input.mutes) : null;
  group = {
    id: 'id-team',
    key: 'team',
    label: 'Equipo',
    componentSets: sets.map(component),
    createdAt: AT,
    updatedAt: AT,
    ...(input.mutes ? { mutingSetKey: 'team-muting' } : {}),
  };
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <PermissionSetGroupDetail
          group={{ ...group, description: null } as PermissionSetGroupDto}
          onGroupUpdated={() => {}}
          onClone={() => {}}
          onDelete={() => {}}
        />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await settle();
}

async function settle() {
  await waitFor(() => {
    expect(calls.some((c) => c.url === '/api/setup/permission-sets')).toBe(true);
    expect(pending).toBe(0);
    expect(document.body.textContent).not.toMatch(/Cargando|Calculando/);
  });
}

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await screen.findByText('Guardaste los cambios de «Equipo».');
}

const COMPONENTS = '/api/setup/permission-set-groups/team/components';
const MUTING = '/api/setup/muting-permission-sets/team-muting';
const put = (mutes: string[]) => ({ method: 'PUT', url: MUTING, body: { label: 'Sin borrado', description: null, mutes } });

const ghost = set('ghost', 'Borrado', []);

describe('saving only the description never sends sets or exceptions', () => {
  it.each([
    ['an ordinary group', { mutes: ['orders:delete'] }, undefined],
    ['an exception no included set gives any more', { mutes: ['invoices:delete'] }, undefined],
    ['an unknown resource', { sets: [set('odd', 'Raro', ['spaceships:fly', 'orders:read'])], mutes: ['spaceships:fly'] }, 'odd'],
    ['a set that no longer exists', { sets: [sales, ghost], mutes: ['orders:delete'] }, undefined],
    ['a managed set', { sets: [set('system', 'Sistema', ['orders:read'], { managedByRepo: true })] }, 'system'],
    ['no sets', { sets: [], mutes: ['orders:delete'] }, undefined],
    ['no people', { mutes: ['orders:delete'] }, 'nobody'],
  ] as const)('%s', async (_name, input, variant) => {
    if (variant === 'odd' || variant === 'system') allSets = [...input.sets!];
    if (variant === 'nobody') people = [];
    await open({ sets: 'sets' in input ? [...input.sets] : undefined, mutes: 'mutes' in input ? [...input.mutes] : undefined });
    openTab(/^Conjuntos/);
    await settle();
    openTab(/^Personas/);
    await settle();
    openTab(/^Resumen/);
    await settle();
    expect(saveBar()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Descripción'), { target: { value: 'Para vender' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toEqual([
      { method: 'PUT', url: '/api/setup/permission-set-groups/team', body: { label: 'Equipo', description: 'Para vender' } },
    ]);
  });
});

describe('sets and exceptions send today’s requests', () => {
  it('adds a set', async () => {
    await open();
    addSet('Facturación');
    expect(writes()).toEqual([]);
    await save();
    expect(writes()).toEqual([{ method: 'POST', url: COMPONENTS, body: { setKey: 'billing' } }]);
  });

  it('removes a set', async () => {
    await open({ sets: [sales, billing] });
    removeSet('Facturación');
    expect(writes()).toEqual([]);
    await save();
    expect(writes()).toEqual([{ method: 'DELETE', url: COMPONENTS, body: { setKey: 'billing' } }]);
  });

  it('creates the first exception', async () => {
    await open();
    addException('orders:delete');
    await save();
    expect(writes()).toEqual([
      {
        method: 'POST',
        url: '/api/setup/muting-permission-sets',
        body: { key: 'team-muting', label: 'Excepción de Equipo', permissionSetGroupKey: 'team', mutes: ['orders:delete'] },
      },
    ]);
  });

  it('adds an exception to the others', async () => {
    await open({ mutes: ['orders:delete'] });
    addException('customers:read');
    await save();
    expect(writes()).toEqual([put(['customers:read', 'orders:delete'])]);
  });

  it('editing the exceptions leaves out the ones no included set gives', async () => {
    await open({ mutes: ['invoices:delete'] });
    addException('customers:read');
    await save();
    expect(writes()).toEqual([put(['customers:read'])]);
  });

  it('removes one exception', async () => {
    await open({ mutes: ['customers:read', 'orders:delete'] });
    removeException('Ver clientes');
    await save();
    expect(writes()).toEqual([put(['orders:delete'])]);
  });

  it('removing the last exception deletes it', async () => {
    await open({ mutes: ['orders:delete'] });
    removeException('Eliminar pedidos');
    await save();
    expect(writes()).toEqual([{ method: 'DELETE', url: MUTING, body: undefined }]);
  });
});

describe('removing a set whose permissions have exceptions', () => {
  it('takes the set out first and then drops the exceptions only it gave', async () => {
    await open({ sets: [sales, billing], mutes: ['invoices:delete', 'orders:delete'] });
    removeSet('Facturación');
    await save();
    expect(writes()).toEqual([{ method: 'DELETE', url: COMPONENTS, body: { setKey: 'billing' } }, put(['orders:delete'])]);
  });

  it('deletes the exception set when none is left', async () => {
    await open({ sets: [sales, billing], mutes: ['invoices:delete'] });
    removeSet('Facturación');
    await save();
    expect(writes()).toEqual([
      { method: 'DELETE', url: COMPONENTS, body: { setKey: 'billing' } },
      { method: 'DELETE', url: MUTING, body: undefined },
    ]);
  });

  it('keeps the exception another included set still gives', async () => {
    await open({ sets: [sales, billing], mutes: ['orders:read'] });
    removeSet('Facturación');
    await save();
    expect(writes()).toEqual([{ method: 'DELETE', url: COMPONENTS, body: { setKey: 'billing' } }]);
  });

  it('discarding sends nothing', async () => {
    await open({ sets: [sales, billing], mutes: ['invoices:delete'] });
    removeSet('Facturación');
    fireEvent.click(within(saveBar()!).getByRole('button', { name: 'Descartar' }));
    expect(saveBar()).toBeNull();
    expect(writes()).toEqual([]);
  });
});

// The screen of an object comes marked with it, as the tab catalogue builds it.
const ordersTab = { tabId: 'tab-dynamic-Order', tabSlug: 'orders', tabLabel: 'Pedidos', appName: 'sellium', appLabel: 'Sellium', permApp: 'sellium', permTab: 'orders' };
const panelTab = { tabId: 't-panel', tabSlug: 'panel', tabLabel: 'Panel', appName: 'sellium', appLabel: 'Sellium', permApp: 'sellium', permTab: 'panel' };
const canDo = () => screen.getByRole('region', { name: 'Qué puede hacer' }).textContent ?? '';

describe('the summary never says more than the server gives', () => {
  const seller = set('seller', 'Vendedor', ['orders:read', 'orders:view_all', 'app.sellium:visible', 'tab.sellium.panel:available', 'tab.sellium.panel:visible']);

  it('says they use an app the group opens, and not once an exception takes it away', async () => {
    tabs = [panelTab, ordersTab];
    allSets = [seller];
    await open({ sets: [seller] });
    expect(canDo()).toContain('Usa Sellium');
    cleanup();
    await open({ sets: [seller], mutes: ['app.sellium:visible'] });
    expect(canDo()).not.toContain('Usa Sellium');
  });

  const said = () =>
    within(screen.getByRole('region', { name: 'Qué puede hacer' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);

  it('leaves the data out of what they do once the exception takes its «Ver» away', async () => {
    tabs = [panelTab];
    allSets = [seller];
    await open({ sets: [seller] });
    expect(said()).toEqual(['Ve: PedidosNo puede cambiarlos. Incluye los de otras personas', 'Usa SelliumPanel']);
    cleanup();
    await open({ sets: [seller], mutes: ['orders:read'] });
    expect(said()).toEqual(['Usa SelliumPanel']);
  });

  it('says they see and delete, and never that they create or edit', async () => {
    tabs = [ordersTab];
    const eraser = set('eraser', 'Baja', ['orders:read', 'orders:delete', 'orders:view_all', 'app.sellium:visible']);
    allSets = [eraser];
    await open({ sets: [eraser] });
    expect(said()).toEqual(['Ve y elimina: PedidosIncluye los de otras personas', 'Usa SelliumPedidos']);
  });
});

describe('VantiOS in the summary', () => {
  const helper = set('helper', 'Asistente', ['tool.vantios:execute']);

  it.each([
    ['is not claimed when the organization does not have it', { status: 403, code: 'MODULE_NOT_LICENSED' }, false],
    ['is still said when whoever looks may not see its actions', { status: 403, code: 'FORBIDDEN' }, true],
  ] as const)('%s', async (_name, reply, said) => {
    vantiosReply = reply;
    allSets = [helper];
    await open({ sets: [helper] });
    expect(canDo().includes('Usa VantiOS')).toBe(said);
  });
});

describe('people of a group', () => {
  it('can be selected on a phone card too', async () => {
    class FakeResizeObserver {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
    await open();
    openTab(/^Personas/);
    await settle();
    const card = within(screen.getByTestId('data-table-cards'));
    fireEvent.click(card.getByRole('checkbox', { name: 'Seleccionar ana' }));
    expect(screen.getByText('1 seleccionada')).toBeTruthy();
    width.mockRestore();
  });
});

describe('more than one of each', () => {
  const stock = set('stock', 'Depósito', ['customers:read']);
  const drop = (setKey: string) => ({ method: 'DELETE', url: COMPONENTS, body: { setKey } });

  it('removes only the set asked for', async () => {
    allSets = [sales, billing, stock];
    await open({ sets: [sales, billing, stock] });
    removeSet('Facturación');
    await save();
    expect(writes()).toEqual([drop('billing')]);
  });

  it('removes two sets in one save', async () => {
    allSets = [sales, billing, stock];
    await open({ sets: [sales, billing, stock] });
    removeSet('Facturación');
    removeSet('Depósito');
    await save();
    expect(writes()).toEqual([drop('billing'), drop('stock')]);
  });

  it('offers a set managed by the system', async () => {
    allSets = [sales, set('system', 'Sistema', ['orders:read'], { managedByRepo: true })];
    await open();
    addSet('Sistema');
    await save();
    expect(writes()).toEqual([{ method: 'POST', url: COMPONENTS, body: { setKey: 'system' } }]);
  });

  it('keeps a typed name when the description changes after it', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'Otro' } });
    fireEvent.change(dialog.getByLabelText('Descripción'), { target: { value: 'D' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Guardaste los cambios de «Otro».');
    expect(writes()).toEqual([
      { method: 'PUT', url: '/api/setup/permission-set-groups/team', body: { label: 'Otro', description: 'D' } },
    ]);
  });
});
