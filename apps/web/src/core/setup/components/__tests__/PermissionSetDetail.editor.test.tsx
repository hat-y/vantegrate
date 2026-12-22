// @vitest-environment jsdom
// S6: the set editor has three tabs (Resumen, Permisos, Personas) that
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
import { openApp, openFields, panel } from './PermissionSetDetail.screen';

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
// Data without a screen of its own is listed in «Configuración».
const level = (object: string, name: string) => {
  openFields(object);
  return within(screen.getByRole('group', { name: `Nivel de acceso a ${object}` })).getByRole('button', { name });
};
const openData = () => openApp('Configuración');
const loaded = () => screen.findByRole('heading', { name: 'Qué puede hacer' });
const entrySelect = (screenName: string) =>
  screen.getByRole('combobox', { name: `Puede entrar a ${screenName}` }) as HTMLSelectElement;
const enter = (screenName: string, value: 'no' | 'hidden' | 'menu') =>
  fireEvent.change(entrySelect(screenName), { target: { value } });
const sw = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;
const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

describe('header of a set', () => {
  it('shows the way back to the list, the name, API name, who modified it, and Clonar / Eliminar', async () => {
    const onClone = vi.fn();
    const onDelete = vi.fn();
    renderEditor({ onClone, onDelete });
    expect(screen.getByRole('heading', { level: 1, name: 'Ventas' })).toBeTruthy();
    const crumbs = within(screen.getByRole('navigation', { name: 'Migas' }));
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
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Resumen', 'Permisos', 'Personas']);
    expect(bar()).toBeNull();
  });
});

describe('one save bar for the whole set', () => {
  it('appears with a change in any tab, names the dirty tabs, and saves one PUT with every grant', async () => {
    renderEditor();
    await openData();
    fireEvent.click(level('Pedido', 'Solo ver'));
    expect(bar()?.textContent).toContain('Tenés cambios sin guardar');
    expect(bar()?.textContent).toContain('En Permisos.');
    expect(screen.getByRole('tab', { name: 'Permisos, con cambios sin guardar' })).toBeTruthy();

    await openApp('Sellium');
    enter('Consola de chat', 'menu');
    expect(bar()?.textContent).toContain('En Permisos.');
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
    await openApp('Arconte');
    enter('Mesa de entrada', 'menu');
    expect(bar()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(bar()).toBeNull();
    expect(entrySelect('Mesa de entrada').value).toBe('no');
    await openData();
    expect(level('Cliente', 'Solo ver').getAttribute('aria-pressed')).toBe('true');
    expect(puts).toHaveLength(0);
  });

  it('keeps the draft when moving between tabs, and drops it when the set is left or another one opens', async () => {
    const { unmount } = renderEditor();
    await openData();
    fireEvent.click(level('Cliente', 'Control total'));
    openTab('Personas');
    await openData();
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
    fireEvent.click(screen.getByRole('link', { name: 'Conjuntos de permisos' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Tenés cambios sin guardar en «Ventas»/)).toBeTruthy();
    expect(nav.router.push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Conjuntos de permisos' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Salir sin guardar' }));
    expect(nav.router.push).toHaveBeenCalledWith('/setup/administracion/permission-sets');
  });

  it('does not ask when nothing changed', async () => {
    renderEditor();
    await openData();
    fireEvent.click(screen.getByRole('link', { name: 'Conjuntos de permisos' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('data: level ↔ permissions, dependencies, fields', () => {
  it('lists each data object with its permissions, records and a field summary', async () => {
    renderEditor();
    await openData();
    expect(box('Ver Cliente').checked).toBe(true);
    expect(box('Ver Pedido').checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Campos de Cliente: Todos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Campos de Pedido: 1 oculto' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar una pantalla' }), { target: { value: 'ped' } });
    expect(screen.queryByRole('checkbox', { name: 'Ver Cliente' })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar una pantalla' }), { target: { value: 'zzz' } });
    expect(screen.getByText('Nada coincide con la búsqueda.')).toBeTruthy();
  });

  it('choosing a level ticks its permissions; touching one by hand makes it «Personalizado»', async () => {
    renderEditor();
    await openData();
    const records = () => (screen.getByRole('combobox', { name: 'Registros de Cliente' }) as HTMLSelectElement).value;
    fireEvent.click(level('Cliente', 'Ver y editar'));
    expect(['Ver', 'Crear', 'Editar', 'Eliminar'].map((n) => box(`${n} Cliente`).checked)).toEqual([true, true, true, false]);
    expect(records()).toBe('own');
    expect(document.body.textContent).toContain('Elegiste «Ver y editar»: se marcaron Ver, Crear y Editar.');
    fireEvent.click(box('Eliminar Cliente'));
    expect(screen.getByText('Ahora está personalizado.')).toBeTruthy();
    fireEvent.click(box('Eliminar Cliente'));
    expect(level('Cliente', 'Ver y editar').getAttribute('aria-pressed')).toBe('true');
  });

  it('blocks a permission until the one it needs is on, and says what else went off when it is removed', async () => {
    renderEditor();
    await openData();
    expect(box('Crear Pedido').disabled).toBe(true);
    expect(box('Crear Pedido').title).toBe('Primero marcá Ver');
    fireEvent.click(level('Pedido', 'Control total'));
    expect(box('Crear Pedido').disabled).toBe(false);
    fireEvent.click(box('Ver Pedido'));
    expect(box('Ver Pedido').checked).toBe(false);
    expect(box('Crear Pedido').checked).toBe(false);
    expect(box('Crear Pedido').disabled).toBe(true);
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
    openFields('Cliente');
    const nombreEditar = screen.getByRole('radio', { name: 'Cliente · Nombre: editar' }) as HTMLInputElement;
    expect(nombreEditar.disabled).toBe(true);
    expect(nombreEditar.title).toBe('Primero marcá Editar');
  });
});

describe('screens and actions of each app', () => {
  it('lists one row per app with its counts, and shows one app at a time', async () => {
    renderEditor();
    await loaded();
    openTab('Permisos');
    const table = within(await screen.findByRole('table', { name: 'Apps' }));
    expect(table.getByRole('row', { name: /Arconte/ }).textContent).toContain('0 de 2');
    expect(table.getByRole('row', { name: /Arconte/ }).textContent).toContain('0 de 7');
    expect(table.getByRole('row', { name: /Sellium/ }).textContent).toContain('1 de 10');
    await openApp('Arconte');
    expect(screen.queryByRole('switch', { name: 'Tomar control' })).toBeNull();
    expect(screen.getByRole('combobox', { name: /Ir a/ })).toBeTruthy();
    expect(entrySelect('Mesa de entrada').value).toBe('no');
    expect(entrySelect('Estadísticas').value).toBe('no');
    // Arconte's own actions (not tied to a screen) are listed once.
    expect(screen.getAllByRole('switch', { name: 'Ver documentos' })).toHaveLength(1);
    fireEvent.change(screen.getByRole('combobox', { name: /Ir a/ }), { target: { value: 'sellium' } });
    expect(entrySelect('Consola de chat').value).toBe('hidden');
    expect(screen.getByText('Abre la consola y lee las conversaciones de los clientes.')).toBeTruthy();
  });

  it('the search of the list finds what is inside an app', async () => {
    renderEditor();
    await loaded();
    openTab('Permisos');
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Buscar app, pantalla o permiso' }), {
      target: { value: 'email' },
    });
    const table = within(screen.getByRole('table', { name: 'Apps' }));
    expect(table.getAllByRole('row')).toHaveLength(2);
    expect(table.getByText('Encontrado: Email (Cliente)')).toBeTruthy();
  });

  it('changing one screen of an app changes only that screen', async () => {
    renderEditor();
    await openApp('Arconte');
    enter('Estadísticas', 'hidden');
    expect(entrySelect('Estadísticas').value).toBe('hidden');
    expect(entrySelect('Mesa de entrada').value).toBe('no');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toContain('tab.arconte.stats:available');
    expect(puts[0].body.grants).not.toContain('tab.arconte.inbox:available');
  });

  it('«No» takes the screen out of the menu too, and warns that its actions cannot be used', async () => {
    renderEditor();
    await openApp('Sellium');
    enter('Consola de chat', 'menu');
    enter('Consola de chat', 'no');
    expect(entrySelect('Consola de chat').value).toBe('no');
    expect(
      screen.getByText(/Hay 1 acción permitida, pero no puede entrar a la pantalla: no se van a poder usar\./),
    ).toBeTruthy();
  });

  it('«Permitir todo» and «Quitar todo» act per app and save the feature keys', async () => {
    renderEditor();
    await openApp('Sellium');
    fireEvent.click(screen.getByRole('button', { name: 'Permitir todo' }));
    expect(screen.getByText('10 de 10 permitidas')).toBeTruthy();
    // Arconte only has its own actions: «Permitir todo» there does not touch Sellium's keys.
    await openApp('Arconte');
    expect(screen.getByText('0 de 7 permitidas')).toBeTruthy();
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

  it('searches the actions, and «Permitir todo» then only covers what is shown', async () => {
    renderEditor();
    await openApp('Sellium');
    const search = () => screen.getByRole('searchbox', { name: 'Buscar una acción' });
    fireEvent.change(search(), { target: { value: 'deriva' } });
    expect(screen.getByText('Asigna o deriva una conversación a otra persona.')).toBeTruthy();
    expect(screen.queryByText('Responde a los clientes por WhatsApp e Instagram.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Permitir todo' }));
    fireEvent.change(search(), { target: { value: '' } });
    expect(screen.getByText('2 de 10 permitidas')).toBeTruthy();
    fireEvent.change(search(), { target: { value: 'zzzz' } });
    expect(screen.getByText('Ninguna acción coincide.')).toBeTruthy();
  });

  it('allows toggling Tomar control directly under Arconte Consola without enabling Sellium tabs', async () => {
    currentTabs = [...TABS, entry('arconte', 'Arconte', 'consola', 'Consola')];
    renderEditor({
      initial: {
        ...base,
        grants: ['tab.arconte.consola:available', 'tool.chat-console-read:execute'],
      },
    });
    await openApp('Arconte');
    fireEvent.click(sw('Tomar control'));
    // Sellium's Consola is closed, yet shows no false warning because Arconte Consola is open.
    await openApp('Sellium');
    expect(sw('Tomar control').getAttribute('aria-checked')).toBe('true');
    expect(panel().queryByText(/no se van a poder usar/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toEqual(
      ['tab.arconte.consola:available', 'tool.chat-console-read:execute', 'tool.chat-console-take-control:execute'].sort(),
    );
  });

  it('lists what VantiOS can do without its grant keys, flags irreversible ones, and saves them', async () => {
    renderEditor();
    await openApp('VantiOS');
    expect(sw('Confirmar pedido').getAttribute('aria-checked')).toBe('true');
    expect(sw('Aprobar documento').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Descripción de Confirmar pedido')).toBeTruthy();
    expect(screen.queryByTitle(new RegExp(CONFIRM))).toBeNull();
    expect(screen.queryByText(CONFIRM)).toBeNull();
    expect(document.body.textContent).not.toContain('tool.vantios');
    expect(screen.getAllByText('sensible').length).toBeGreaterThan(0);

    fireEvent.click(sw('Marcar pedido como enviado'));
    fireEvent.click(sw('Confirmar pedido'));
    fireEvent.click(sw('Modelos'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const grants = puts[0].body.grants ?? [];
    expect(grants).toContain(SHIP);
    expect(grants).toContain('tool.vantios-models:execute');
    expect(grants).not.toContain(CONFIRM);
    expect(grants).toContain('setup:manage');
  });

  it('shows no VantiOS app where the organization does not have it', async () => {
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      String(url) === '/api/setup/vantios/actions'
        ? json({ message: 'module not licensed' }, 403)
        : original(url, init),
    );
    renderEditor();
    await loaded();
    openTab('Permisos');
    const table = within(await screen.findByRole('table', { name: 'Apps' }));
    expect(table.getByRole('button', { name: 'Sellium' })).toBeTruthy();
    expect(table.queryByRole('button', { name: 'VantiOS' })).toBeNull();
  });
});

describe('Resumen', () => {
  it('generates a calm «Qué puede hacer» from the draft: one grid, no pills, no sensitive banner', async () => {
    renderEditor();
    await openData();
    await openApp('Sellium');
    fireEvent.click(sw('Abrir Sellium'));
    openTab('Resumen');
    expect(screen.getByRole('heading', { name: 'Qué puede hacer' })).toBeTruthy();
    expect(screen.queryByText('Sin permisos sensibles')).toBeNull();
    expect(screen.queryByText(/Puede borrar/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver en Datos' })).toBeNull();
    await openData();
    fireEvent.click(level('Pedido', 'Control total'));
    openTab('Resumen');
    fireEvent.click(screen.getByRole('button', { name: 'Ver detalle' }));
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

  it('shows «Nombre y descripción» with Nombre and Descripción first and one secondary line', async () => {
    renderEditor();
    await loaded();
    const section = within(screen.getByRole('region', { name: 'Nombre y descripción' }));
    expect(section.getByLabelText('Nombre')).toBeTruthy();
    expect(section.getByLabelText('Descripción')).toBeTruthy();
    expect(section.getByText('Nombre interno').closest('p')!.textContent).toMatch(
      /^Nombre interno ventas · Modificado por Lucía Fernández · \S.+/,
    );
    expect(section.queryByText('Creado')).toBeNull();
  });

  it('edits the name and description in «Nombre y descripción» through the same save bar', async () => {
    renderEditor();
    await loaded();
    const section = within(screen.getByRole('region', { name: 'Nombre y descripción' }));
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
    await loaded();
    const section = within(screen.getByRole('region', { name: 'Nombre y descripción' }));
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
      within(screen.getByRole('region', { name: 'Nombre y descripción' })).getByLabelText('Descripción'),
      { target: { value: 'Nueva' } },
    );
    expect(bar()?.textContent).toContain('En Resumen y Permisos.');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.label).toBe('Ventas');
    expect(puts[0].body.description).toBe('Nueva');
    expect(puts[0].body.grants).toEqual(['setup:manage', 'tab.sellium.chat-console:available', 'tool.chat-console-read:execute', CONFIRM].sort());
  });
});
