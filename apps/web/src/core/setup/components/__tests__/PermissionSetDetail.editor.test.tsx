// @vitest-environment jsdom
// T5 / S4, S8, S10: the set editor has four tabs (Resumen, Datos, Apps y acciones, Personas) that
// edit ONE draft of the grants, with one save bar. Only the HTTP boundary is mocked.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import type { PermissionSetDto } from '../../permissions/types';

const nav = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetDetail } from '../PermissionSetDetail';
import { gridLines } from './groupDetailScreen';

const AT = '2026-01-01T00:00:00.000Z';
const CONFIRM = 'tool.vantios-orders-confirm:execute';
const SHIP = 'tool.vantios-orders-ship:execute';
const APPROVE = 'tool.vantios-arconte-approve:execute';

const base: PermissionSetDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  description: 'Atienden clientes',
  grants: [
    'customers:read',
    'customers.created:read',
    'customers.email:read',
    'customers.name:read',
    'tab.sellium.chat-console:available',
    'tool.chat-console-read:execute',
    'setup:manage',
    CONFIRM,
  ],
  createdAt: AT,
  updatedAt: AT,
  createdBy: 'Lucía',
  lastModifiedBy: 'Lucía Fernández',
};

const CATALOG = {
  objects: [
    { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
    { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
  ],
  fields: [
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'name', fieldLabel: 'Nombre' },
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'email', fieldLabel: 'Email' },
    {
      resource: 'customers',
      objectLabel: 'Cliente',
      fieldApiName: 'created',
      fieldLabel: 'Creado el',
      lockedReason: 'Lo completa el sistema al crear el registro.',
    },
    { resource: 'orders', objectLabel: 'Pedido', fieldApiName: 'total', fieldLabel: 'Total' },
  ],
};
const entry = (appName: string, appLabel: string, tabSlug: string, tabLabel: string) => ({
  appName,
  appLabel,
  tabSlug,
  tabLabel,
  tabId: `tab-${appName}-${tabSlug}`,
  permApp: appName,
  permTab: tabSlug,
});
const TABS = [
  entry('arconte', 'Arconte', 'inbox', 'Mesa de entrada'),
  entry('arconte', 'Arconte', 'stats', 'Estadísticas'),
  entry('sellium', 'Sellium', 'chat-console', 'Consola de chat'),
];
const action = (key: string, app: string, label: string, grantKey: string, reversible = true) =>
  ({
    key,
    app,
    label,
    description: `Descripción de ${label}`,
    group: 'A',
    grantKey,
    requiredCapability: 'orders:edit',
    reversible,
    riskNote: 'Nota.',
    permissionSets: [],
  }) as unknown as VantiosActionDto;
const ACTIONS = [
  action('arconte.approve_doc', 'arconte', 'Aprobar documento', APPROVE, false),
  action('orders.confirm', 'orders', 'Confirmar pedido', CONFIRM),
  action('orders.ship', 'orders', 'Marcar pedido como enviado', SHIP),
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Put = { url: string; body: { grants?: string[]; label?: string; description?: string | null } };
let puts: Put[];
let putReply: (n: number) => Response | undefined;
let currentTabs = TABS;

beforeEach(() => {
  puts = [];
  putReply = () => undefined;
  currentTabs = [...TABS];
  nav.router.push.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/object-catalog') return json(CATALOG);
      if (url === '/api/setup/tab-catalog') return json({ tabs: currentTabs });
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url === '/api/setup/permission-sets/ventas' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Put['body'];
        puts.push({ url, body });
        const failed = putReply(puts.length);
        if (failed) return failed;
        return json({ ...base, ...body, grants: body.grants ?? base.grants, updatedAt: '2026-02-02T00:00:00.000Z' });
      }
      if (url === '/api/setup/permission-sets/ventas/assignments') return json({ assignments: [] });
      if (url === '/api/setup/users') return json({ users: [] });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({
  initial = base,
  onClone = () => {},
  onDelete = () => {},
}: {
  initial?: PermissionSetDto;
  onClone?: () => void;
  onDelete?: () => void;
}) {
  const [set, setSet] = useState(initial);
  return (
    <PermissionSetDetail set={set} onSetUpdated={setSet} onClone={onClone} onDelete={onDelete} />
  );
}
const renderEditor = (props: React.ComponentProps<typeof Host> = {}) =>
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host {...props} />
      </ToastProvider>
    </QueryTestWrapper>,
  );

// A tab with unsaved changes also says so in its name, so open by the start of it.
const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${name}`) }));
const bar = () => screen.queryByRole('region', { name: 'Cambios sin guardar' });
const level = (object: string, name: string) =>
  within(screen.getByRole('group', { name: `Nivel de acceso a ${object}` })).getByRole('button', { name });
async function openData() {
  await screen.findByRole('tab', { name: 'Datos' });
  openTab('Datos');
  await screen.findByRole('group', { name: 'Nivel de acceso a Cliente' });
}
const pickObject = (label: string) =>
  fireEvent.click(within(screen.getByRole('list', { name: 'Objetos' })).getByRole('button', { name: new RegExp(`^${label}`) }));
// One app at a time (titled with the app name only), chosen in the «Apps» list; its tabs are groups
// inside it, and so are the actions of each tab. A search shows every matching app at once.
const pickApp = (name: string) =>
  fireEvent.click(within(screen.getByRole('list', { name: 'Apps' })).getByRole('button', { name: new RegExp(`^${name}`) }));
const app = (name: string) => {
  if (!screen.queryByRole('region', { name })) pickApp(name);
  return within(screen.getByRole('region', { name }));
};
const tabRow = (appName: string, tabLabel: string) => within(app(appName).getByRole('group', { name: tabLabel }));

describe('header of a set', () => {
  it('shows crumbs that land on /setup, the name, API name, who modified it, and Clonar / Eliminar', async () => {
    const onClone = vi.fn();
    const onDelete = vi.fn();
    renderEditor({ onClone, onDelete });
    expect(screen.getByRole('heading', { level: 1, name: 'Ventas' })).toBeTruthy();
    const crumbs = within(screen.getByRole('navigation', { name: 'Migas' }));
    expect(crumbs.getByRole('link', { name: 'Configuración' }).getAttribute('href')).toBe('/setup');
    expect(crumbs.getByRole('link', { name: 'Conjuntos de permisos' }).getAttribute('href')).toBe(
      '/setup/administracion/permission-sets',
    );
    expect(document.querySelector('a[href="/setup/administracion"]')).toBeNull();
    expect(screen.getAllByText('Atienden clientes').length).toBeGreaterThan(0);
    expect(screen.getAllByText('ventas').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Modificado por Lucía Fernández/).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('Last Modified By');
    fireEvent.click(screen.getByRole('button', { name: 'Clonar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(onClone).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
    await screen.findByRole('tab', { name: 'Datos' });
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Resumen',
      'Datos',
      'Apps y acciones',
      'Personas',
    ]);
    expect(bar()).toBeNull();
  });
});

describe('one save bar for the whole set', () => {
  it('appears with a change in any tab, names the dirty tabs, and saves one PUT with every grant', async () => {
    renderEditor();
    await openData();
    pickObject('Pedido');
    fireEvent.click(level('Pedido', 'Solo ver'));
    expect(bar()?.textContent).toContain('Tenés cambios sin guardar');
    expect(bar()?.textContent).toContain('En Datos.');
    expect(screen.getByRole('tab', { name: 'Datos, con cambios sin guardar' })).toBeTruthy();

    openTab('Apps y acciones');
    fireEvent.click(tabRow('Sellium', 'Consola de chat').getByRole('switch', { name: 'La ve en su menú' }));
    expect(bar()?.textContent).toContain('En Datos y Apps y acciones.');
    expect(screen.getByRole('tab', { name: 'Apps y acciones, con cambios sin guardar' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Resumen' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({
      grants: [
        'customers.created:read',
        'customers.email:read',
        'customers.name:read',
        'customers:read',
        'orders.total:read',
        'orders:read',
        'setup:manage',
        'tab.sellium.chat-console:available',
        'tab.sellium.chat-console:visible',
        'tool.chat-console-read:execute',
        CONFIRM,
      ].sort(),
    });
    expect(await screen.findByText('Guardaste los cambios de «Ventas».')).toBeTruthy();
    await waitFor(() => expect(bar()).toBeNull());
    expect(screen.queryByRole('tab', { name: /con cambios sin guardar/ })).toBeNull();
  });

  it('Descartar goes back to the saved grants in every tab and sends nothing', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Sin acceso'));
    openTab('Apps y acciones');
    fireEvent.click(tabRow('Arconte', 'Mesa de entrada').getByRole('switch', { name: 'Puede abrirla' }));
    expect(bar()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(bar()).toBeNull();
    expect(tabRow('Arconte', 'Mesa de entrada').getByRole('switch', { name: 'Puede abrirla' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    openTab('Datos');
    expect(level('Cliente', 'Solo ver').getAttribute('aria-pressed')).toBe('true');
    expect(puts).toHaveLength(0);
  });

  it('keeps the draft when moving between tabs, and drops it when the set is left or another one opens', async () => {
    const { unmount } = renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Control total'));
    openTab('Personas');
    openTab('Datos');
    expect(level('Cliente', 'Control total').getAttribute('aria-pressed')).toBe('true');
    unmount();

    renderEditor();
    await openData();
    expect(level('Cliente', 'Solo ver').getAttribute('aria-pressed')).toBe('true');
    expect(bar()).toBeNull();
    cleanup();

    const other: PermissionSetDto = { ...base, key: 'otro', label: 'Otro', grants: [] };
    const { rerender } = render(
      <QueryTestWrapper>
        <ToastProvider>
          <PermissionSetDetail set={base} onSetUpdated={() => {}} onClone={() => {}} onDelete={() => {}} />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    await openData();
    fireEvent.click(level('Cliente', 'Control total'));
    expect(bar()).toBeTruthy();
    rerender(
      <QueryTestWrapper>
        <ToastProvider>
          <PermissionSetDetail set={other} onSetUpdated={() => {}} onClone={() => {}} onDelete={() => {}} />
        </ToastProvider>
      </QueryTestWrapper>,
    );
    expect(bar()).toBeNull();
  });

  it('a failed save says so with «Reintentar», keeps the changes, and the retry sends the same grants', async () => {
    putReply = (n) => (n === 1 ? json({ message: 'boom' }, 500) : undefined);
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Control total'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('No se pudo guardar. Reintentá.')).toBeTruthy();
    expect(screen.getByText('Tus cambios siguen acá: no se perdió nada.')).toBeTruthy();
    expect(bar()).toBeTruthy();
    expect(level('Cliente', 'Control total').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/Guardaste los cambios/)).toBeNull();

    // The toast shows in the same tick that the save lock is released, but the toast's button calls
    // the latest save handler, which is refreshed in an effect after that render. Wait for the bar
    // to leave «Guardando…» and for those effects to flush, or the click can hit the stale handler
    // (still «saving») and send nothing: this was the CI flake (the retry request never recorded).
    await screen.findByRole('button', { name: 'Guardar cambios' });
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].body).toEqual(puts[0].body);
    expect(await screen.findByText('Guardaste los cambios de «Ventas».')).toBeTruthy();
    await waitFor(() => expect(bar()).toBeNull());
  });

  it('asks before leaving through a link while there are unsaved changes', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Sin acceso'));
    fireEvent.click(screen.getByRole('link', { name: 'Configuración' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Tenés cambios sin guardar en «Ventas»/)).toBeTruthy();
    expect(nav.router.push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Configuración' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Salir sin guardar' }));
    expect(nav.router.push).toHaveBeenCalledWith('/setup');
  });

  it('does not ask when nothing changed', async () => {
    renderEditor();
    await openData();
    fireEvent.click(screen.getByRole('link', { name: 'Configuración' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Datos: level ↔ permissions, dependencies, fields', () => {
  it('lists the objects with a search, level and a field summary each', async () => {
    renderEditor();
    await openData();
    const list = within(screen.getByRole('list', { name: 'Objetos' }));
    expect(list.getByRole('button', { name: /^Cliente.*Solo ver.*Ve 3 de 3 campos · edita 0/ })).toBeTruthy();
    expect(list.getByRole('button', { name: /^Pedido.*Sin acceso.*No ve ningún campo/ })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar un objeto' }), { target: { value: 'ped' } });
    expect(list.queryByRole('button', { name: /^Cliente/ })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar un objeto' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No hay objetos con ese nombre')).toBeTruthy();
  });

  it('choosing a level ticks its permissions; touching one by hand makes it «Personalizado»', async () => {
    renderEditor();
    await openData();
    const perm = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    fireEvent.click(level('Cliente', 'Ver y editar'));
    expect(['Ver', 'Crear', 'Editar'].map((n) => perm(n).checked)).toEqual([true, true, true]);
    expect(['Eliminar', 'Ver los de todos', 'Modificar los de todos'].map((n) => perm(n).checked)).toEqual([
      false,
      false,
      false,
    ]);
    expect(document.body.textContent).toContain('Elegiste «Ver y editar»: se marcaron Ver, Crear y Editar.');
    fireEvent.click(perm('Eliminar'));
    expect(level('Cliente', 'Personalizado').getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain(
      'El nivel ahora es «Personalizado» porque cambiaste un permiso a mano.',
    );
    fireEvent.click(perm('Eliminar'));
    expect(level('Cliente', 'Ver y editar').getAttribute('aria-pressed')).toBe('true');
  });

  it('blocks a permission until the one it needs is on, and says what else went off when it is removed', async () => {
    renderEditor();
    await openData();
    pickObject('Pedido');
    const perm = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    expect(perm('Crear').disabled).toBe(true);
    expect(document.body.textContent).toContain('Primero activá «Ver».');
    fireEvent.click(level('Pedido', 'Control total'));
    expect(perm('Crear').disabled).toBe(false);
    fireEvent.click(perm('Ver'));
    expect(perm('Ver').checked).toBe(false);
    expect(perm('Crear').checked).toBe(false);
    expect(perm('Crear').disabled).toBe(true);
    expect(document.body.textContent).toContain('También se quitó');
    expect(document.body.textContent).toContain('porque dependía de «Ver».');
    // Back to where it started: a change that cancels itself is not a change.
    expect(bar()).toBeNull();
  });

  it('sets each field to Oculto, Ver or Editar and writes the read / edit pair', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Ver y editar'));
    const radio = (field: string, value: string) =>
      screen.getByRole('radio', { name: `Cliente · ${field}: ${value}` }) as HTMLInputElement;
    expect(radio('Nombre', 'editar').checked).toBe(true);
    fireEvent.click(radio('Nombre', 'ver'));
    fireEvent.click(radio('Email', 'oculto'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const grants = puts[0].body.grants ?? [];
    expect(grants).toContain('customers.name:read');
    expect(grants).not.toContain('customers.name:edit');
    expect(grants).not.toContain('customers.email:read');
    expect(grants).not.toContain('customers.email:edit');
  });

  it('«Aplicar a todos» respects the search and the locked fields, and locked ones say why', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Ver y editar'));
    const created = screen.getByRole('radio', { name: 'Cliente · Creado el: editar' }) as HTMLInputElement;
    expect(created.disabled).toBe(true);
    expect(screen.getByText('Lo completa el sistema al crear el registro.')).toBeTruthy();
    const apply = within(screen.getByRole('group', { name: 'Aplicar a todos los campos' }));
    fireEvent.click(apply.getByRole('button', { name: 'Oculto' }));
    expect((screen.getByRole('radio', { name: 'Cliente · Nombre: oculto' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Cliente · Email: oculto' }) as HTMLInputElement).checked).toBe(true);
    expect(created.checked).toBe(true);
    expect(document.body.textContent).toContain('Aplicaste «Oculto» a 2 campos. Los campos con candado no cambian.');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar un campo' }), { target: { value: 'ema' } });
    expect(screen.queryByRole('radio', { name: 'Cliente · Nombre: oculto' })).toBeNull();
    fireEvent.click(apply.getByRole('button', { name: 'Ver' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar un campo' }), { target: { value: '' } });
    expect((screen.getByRole('radio', { name: 'Cliente · Email: ver' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Cliente · Nombre: oculto' }) as HTMLInputElement).checked).toBe(true);
  });

  it('Editar of a field is blocked while the object has no Editar', async () => {
    renderEditor();
    await openData();
    const nombreEditar = screen.getByRole('radio', { name: 'Cliente · Nombre: editar' }) as HTMLInputElement;
    expect(nombreEditar.disabled).toBe(true);
    expect(document.body.textContent).toContain('«Editar» está bloqueado porque el objeto no tiene el permiso Editar.');
  });
});

describe('Apps y acciones', () => {
  it('shows one app at a time, chosen in the list: its tabs first and then its actions', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    const list = within(screen.getByRole('list', { name: 'Apps' }));
    const names = list.getAllByRole('button').map((b) => b.textContent ?? '');
    expect(names.filter((n) => n.startsWith('Arconte'))).toEqual(['Arconte0 de 8']);
    expect(names.filter((n) => n.startsWith('Sellium'))).toEqual(['Sellium1 de 10']);
    pickApp('Arconte');
    expect(screen.queryByRole('region', { name: 'Sellium' })).toBeNull();
    expect(list.getByRole('button', { name: /^Arconte/ }).getAttribute('aria-pressed')).toBe('true');
    // The phone uses a native select with the same apps.
    expect((screen.getByRole('combobox', { name: 'Apps' }) as HTMLSelectElement).value).toBe('arconte');
    expect(document.body.textContent).not.toContain('Procesar');
    expect(document.body.textContent).not.toContain('Arconte ·');

    const arconte = app('Arconte');
    // Two tabs of Arconte: two rows, each with its own pair of switches, and then the actions of the app.
    expect(arconte.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
      'Mesa de entrada',
      'Estadísticas',
      'Acciones de Arconte',
    ]);
    expect(arconte.getAllByRole('switch', { name: 'Puede abrirla' })).toHaveLength(2);
    expect(arconte.getAllByRole('switch', { name: 'La ve en su menú' })).toHaveLength(2);
    expect(
      (tabRow('Arconte', 'Mesa de entrada').getByRole('switch', { name: 'La ve en su menú' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // Arconte's own actions (not tied to a tab) sit once in the same block.
    expect(arconte.getByText('0 de 8 acciones permitidas')).toBeTruthy();
    expect(arconte.getAllByRole('switch', { name: 'Ver documentos' })).toHaveLength(1);
    expect(arconte.getAllByText('Para verla en el menú, primero tiene que poder abrirla.')).toHaveLength(1);

    const sellium = tabRow('Sellium', 'Consola de chat');
    expect(sellium.getByRole('switch', { name: 'Puede abrirla' }).getAttribute('aria-checked')).toBe('true');
    expect(sellium.getByRole('switch', { name: 'La ve en su menú' }).getAttribute('aria-checked')).toBe('false');
    expect(app('Sellium').getByText('1 de 10 acciones permitidas')).toBeTruthy();
    const actions = tabRow('Sellium', 'Acciones de Consola de chat');
    expect(actions.getByText('Abre la consola y lee las conversaciones de los clientes.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Permisos de feature');
  });

  it('toggling a tab of an app with several tabs changes only that tab', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    fireEvent.click(tabRow('Arconte', 'Estadísticas').getByRole('switch', { name: 'Puede abrirla' }));
    expect(tabRow('Arconte', 'Estadísticas').getByRole('switch', { name: 'Puede abrirla' }).getAttribute('aria-checked')).toBe('true');
    expect(tabRow('Arconte', 'Mesa de entrada').getByRole('switch', { name: 'Puede abrirla' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toContain('tab.arconte.stats:available');
    expect(puts[0].body.grants).not.toContain('tab.arconte.inbox:available');
  });

  it('removing «Puede abrirla» also removes «La ve en su menú» and says so', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    const sellium = tabRow('Sellium', 'Consola de chat');
    fireEvent.click(sellium.getByRole('switch', { name: 'La ve en su menú' }));
    expect(sellium.getByRole('switch', { name: 'La ve en su menú' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sellium.getByRole('switch', { name: 'Puede abrirla' }));
    expect(sellium.getByRole('switch', { name: 'Puede abrirla' }).getAttribute('aria-checked')).toBe('false');
    expect(sellium.getByRole('switch', { name: 'La ve en su menú' }).getAttribute('aria-checked')).toBe('false');
    expect(
      sellium.getByText(
        'Al quitar «Puede abrirla» también se quitó «La ve en su menú»: sin acceso a la pestaña no puede aparecer en el menú.',
      ),
    ).toBeTruthy();
    expect(
      tabRow('Sellium', 'Acciones de Consola de chat').getByText(/Hay 1 acción permitida, pero no puede abrir la pestaña: no se van a poder usar\./),
    ).toBeTruthy();
  });

  it('«Permitir todo» and «Quitar todo» act per app and save the feature keys', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    const sellium = app('Sellium');
    fireEvent.click(sellium.getByRole('button', { name: 'Permitir todo' }));
    expect(sellium.getByText('10 de 10 acciones permitidas')).toBeTruthy();
    // Arconte only has its own actions: «Permitir todo» there does not touch Sellium's keys.
    expect(app('Arconte').getByText('0 de 8 acciones permitidas')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toEqual(
      expect.arrayContaining([
        'tool.chat-console-read:execute',
        'tool.chat-console-send:execute',
        'tool.chat-console-take-control:execute',
        'tool.chat-console-return-control:execute',
        'tool.chat-console-transfer:execute',
        'tool.chat-console-close:execute',
        'tool.chat-console-dismiss:execute',
        'tool.chat-folders:execute',
        'tool.bot-environment:execute',
        'tool.assistant-runtime:execute',
      ]),
    );
    expect(puts[0].body.grants).toContain('setup:manage');
  });

  it('searches the actions, and says «Permitir todo» then only covers what is shown', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar una acción' }), { target: { value: 'deriva' } });
    expect(screen.getByRole('status').textContent).toContain(
      'Con la búsqueda activa, «Permitir todo» y «Quitar todo» afectan solo a las acciones que ves.',
    );
    expect(screen.getByText('Asigna o deriva una conversación a otra persona.')).toBeTruthy();
    expect(screen.queryByText('Responde a los clientes por WhatsApp e Instagram.')).toBeNull();
    fireEvent.click(app('Sellium').getByRole('button', { name: 'Permitir todo' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar una acción' }), { target: { value: '' } });
    expect(app('Sellium').getByText('2 de 10 acciones permitidas')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar una acción' }), { target: { value: 'zzzz' } });
    expect(screen.getByText('No encontramos esa acción')).toBeTruthy();
  });

  it('allows toggling Tomar control directly under Arconte Consola without enabling Sellium tabs', async () => {
    currentTabs = [...TABS, entry('arconte', 'Arconte', 'consola', 'Consola')];
    renderEditor({
      initial: {
        ...base,
        grants: ['tab.arconte.consola:available', 'tool.chat-console-read:execute'],
      },
    });
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    const arconteConsole = tabRow('Arconte', 'Acciones de Consola');
    fireEvent.click(arconteConsole.getByRole('switch', { name: 'Tomar control' }));
    // Sellium's Consola row is closed, yet shows no false "no se van a poder usar" warning because Arconte Consola is open.
    expect(
      tabRow('Sellium', 'Acciones de Consola de chat').queryByText(/no se van a poder usar/),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toEqual(
      ['tab.arconte.consola:available', 'tool.chat-console-read:execute', 'tool.chat-console-take-control:execute'].sort(),
    );
  });

  it('lists what VantiOS can do with its grant only as a tooltip, flags irreversible ones, and saves them', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    await within(screen.getByRole('list', { name: 'Apps' })).findByRole('button', { name: /^VantiOS/ });
    pickApp('VantiOS');
    expect(await screen.findByRole('heading', { name: 'Lo que VantiOS puede hacer por esta persona' })).toBeTruthy();
    expect(screen.getByText('Solo funciona si además puede abrir la pestaña de la app.')).toBeTruthy();
    const section = within(screen.getByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' }));
    expect(section.queryByRole('switch', { name: 'Confirmar pedido' })).toBeNull();
    fireEvent.click(section.getByRole('button', { name: /^Acciones en Pedidos de Sellium/ }));
    fireEvent.click(section.getByRole('button', { name: /^Acciones en Arconte/ }));
    expect(section.getByRole('switch', { name: 'Confirmar pedido' }).getAttribute('aria-checked')).toBe('true');
    expect(section.getByRole('switch', { name: /^Aprobar documento/ }).getAttribute('aria-checked')).toBe('false');
    expect(section.getByText('Descripción de Confirmar pedido')).toBeTruthy();
    expect(screen.queryByTitle(new RegExp(CONFIRM))).toBeNull();
    expect(screen.queryByText(CONFIRM)).toBeNull();
    expect(document.body.textContent).not.toContain('tool.vantios');
    expect(screen.getAllByText('sensible').length).toBeGreaterThan(0);

    fireEvent.click(section.getByRole('switch', { name: 'Marcar pedido como enviado' }));
    fireEvent.click(section.getByRole('switch', { name: 'Confirmar pedido' }));
    fireEvent.click(section.getByRole('switch', { name: 'Modelos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const grants = puts[0].body.grants ?? [];
    expect(grants).toContain(SHIP);
    expect(grants).toContain('tool.vantios-models:execute');
    expect(grants).not.toContain(CONFIRM);
    expect(grants).toContain('setup:manage');
  });

  it('shows no VantiOS block where the organization does not have it', async () => {
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      String(url) === '/api/setup/vantios/actions'
        ? json({ message: 'module not licensed' }, 403)
        : original(url, init),
    );
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    openTab('Apps y acciones');
    const list = within(await screen.findByRole('list', { name: 'Apps' }));
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[0] === '/api/setup/vantios/actions')).toBe(true));
    expect(list.getByRole('button', { name: /^Sellium/ })).toBeTruthy();
    expect(list.queryByRole('button', { name: /^VantiOS/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Lo que VantiOS puede hacer por esta persona' })).toBeNull();
  });
});

describe('Resumen', () => {
  it('generates a calm «Qué puede hacer» from the draft: one grid, no pills, no sensitive banner', async () => {
    renderEditor();
    await openData();
    openTab('Resumen');
    expect(screen.getByRole('heading', { name: 'Qué puede hacer' })).toBeTruthy();
    expect(screen.queryByText('Sin permisos sensibles')).toBeNull();
    expect(screen.queryByText(/Puede borrar/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver en Datos' })).toBeNull();
    openTab('Datos');
    pickObject('Pedido');
    fireEvent.click(level('Pedido', 'Control total'));
    openTab('Resumen');
    expect(screen.queryByText('sensible')).toBeNull();
    expect(document.body.textContent).not.toContain('Incluye permisos sensibles');
    expect(document.body.textContent).not.toContain('eliminar (pedido)');
    expect(screen.queryByRole('alert')).toBeNull();
    const can = screen.getByRole('region', { name: 'Qué puede hacer' });
    expect(gridLines(can)).toContain(
      'Pedido · ver, crear, editar, eliminar, ver los de todos, modificar los de todos',
    );
    const console = within(within(can).getByRole('table', { name: 'Apps y acciones' })).getByRole('row', { name: /^Consola de chat/ });
    expect(within(console).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Abre, sin menú', 'Ver conversaciones']);
    // The sensitive sentence and its link are gone: nothing to read below the lists.
    expect(screen.queryByRole('note')).toBeNull();
    expect(document.body.textContent).not.toContain('Puede borrar registros');
    expect(screen.queryByRole('button', { name: 'Ver en Datos' })).toBeNull();
  });

  it('shows «Datos del conjunto» with Nombre and Descripción first and one secondary line', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    const section = within(screen.getByRole('region', { name: 'Datos del conjunto' }));
    expect(section.getByLabelText('Nombre')).toBeTruthy();
    expect(section.getByLabelText('Descripción')).toBeTruthy();
    expect(section.getByText('Nombre de API').closest('p')!.textContent).toMatch(
      /^Nombre de API ventas · Modificado por Lucía Fernández · \S.+/,
    );
    expect(section.queryByText('Creado')).toBeNull();
  });

  it('edits the name and description in «Datos del conjunto» through the same save bar', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    const section = within(screen.getByRole('region', { name: 'Datos del conjunto' }));
    fireEvent.change(section.getByLabelText('Nombre'), { target: { value: 'Ventas Norte' } });
    fireEvent.change(section.getByLabelText('Descripción'), { target: { value: '  ' } });
    expect(bar()?.textContent).toContain('En Resumen.');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body).toEqual({ label: 'Ventas Norte', description: null });
    expect(await screen.findByText('Guardaste los cambios de «Ventas Norte».')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Ventas Norte' })).toBeTruthy();
  });

  it('refuses an empty name: says why and sends nothing', async () => {
    renderEditor();
    await screen.findByRole('tab', { name: 'Datos' });
    const section = within(screen.getByRole('region', { name: 'Datos del conjunto' }));
    fireEvent.change(section.getByLabelText('Nombre'), { target: { value: ' ' } });
    expect(screen.getByText('El nombre no puede quedar vacío.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(puts).toHaveLength(0);
    expect(screen.queryByText(/Guardaste los cambios/)).toBeNull();
  });

  it('sends label, description and grants together when both changed', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Sin acceso'));
    openTab('Resumen');
    fireEvent.change(
      within(screen.getByRole('region', { name: 'Datos del conjunto' })).getByLabelText('Descripción'),
      { target: { value: 'Nueva' } },
    );
    expect(bar()?.textContent).toContain('En Resumen y Datos.');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.label).toBe('Ventas');
    expect(puts[0].body.description).toBe('Nueva');
    expect(puts[0].body.grants).toEqual(['setup:manage', 'tab.sellium.chat-console:available', 'tool.chat-console-read:execute', CONFIRM].sort());
  });
});
