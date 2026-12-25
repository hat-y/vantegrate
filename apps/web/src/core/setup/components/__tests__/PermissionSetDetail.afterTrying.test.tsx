// @vitest-environment jsdom
// S19 a, d, e: after trying the app. No notes about hidden or orange permissions, every grant has its
// control, the name and description are edited in a window from the title, and people are links.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { withArconteCatalog } from '../../permissions/arconteFields';
import type { PermissionSetDto } from '../../permissions/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (href: string) => push(href), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetDetail } from '../PermissionSetDetail';

const AT = '2026-01-01T00:00:00.000Z';

const RAW_CATALOG = {
  objects: [
    { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
    { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
    { resource: 'visits', label: 'Visita', apiName: 'Visit__c', isSystem: false },
  ],
  fields: [
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'name', fieldLabel: 'Nombre' },
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'email', fieldLabel: 'Email' },
    { resource: 'customers', objectLabel: 'Cliente', fieldApiName: 'created', fieldLabel: 'Creado el', lockedReason: 'Lo completa el sistema.' },
    { resource: 'orders', objectLabel: 'Pedido', fieldApiName: 'total', fieldLabel: 'Total' },
  ],
};
const CATALOG = withArconteCatalog(RAW_CATALOG);

const MARKED: Record<string, string> = { customers: 'Customer', orders: 'Order' };
const entry = (appName: string, appLabel: string, tabSlug: string, tabLabel: string) => ({
  appName,
  appLabel,
  tabSlug,
  tabLabel,
  // The screen of an object comes marked with it, as the tab catalogue builds it.
  tabId: MARKED[tabSlug] ? `tab-dynamic-${MARKED[tabSlug]}` : `tab-${appName}-${tabSlug}`,
  permApp: appName,
  permTab: tabSlug,
});
// `customers` is a screen of two apps and the console is in both (one grant, two places).
const TABS = [
  entry('arconte', 'Arconte', 'inbox', 'Mesa de entrada'),
  entry('arconte', 'Arconte', 'consola', 'Consola'),
  entry('arconte', 'Arconte', 'customers', 'Clientes'),
  entry('sellium', 'Sellium', 'chat-console', 'Consola'),
  entry('sellium', 'Sellium', 'customers', 'Clientes'),
  entry('sellium', 'Sellium', 'orders', 'Pedidos'),
];
const ACTIONS = [
  { key: 'orders.confirm', app: 'orders', label: 'Confirmar pedido', description: 'Confirma.', grantKey: 'tool.vantios-orders-confirm:execute', reversible: true },
  { key: 'arconte.approve_doc', app: 'arconte', label: 'Aprobar documento', description: 'Aprueba.', grantKey: 'tool.vantios-arconte-approve:execute', reversible: false },
] as unknown as VantiosActionDto[];

const BASE: PermissionSetDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  description: 'Atienden clientes',
  grants: [],
  createdAt: AT,
  updatedAt: AT,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const USERS = [
  { id: 'u1', email: 'ana@x.com', displayName: 'Ana', isActive: true, photoUrl: '/api/v1/users/u1/photo?v=1' },
  { id: 'u2', email: 'bob@x.com', displayName: 'Bob', isActive: true },
];
let assigned: Array<{ userId: string; grantedAt: string }>;
let groups: unknown[];
const push = vi.fn();
let puts: Array<{ grants?: string[]; description?: string | null; label?: string }>;

beforeEach(() => {
  puts = [];
  assigned = [];
  groups = [];
  push.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/object-catalog') return json(CATALOG);
      if (url === '/api/setup/tab-catalog') return json({ tabs: TABS });
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url === '/api/setup/permission-sets/ventas' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as (typeof puts)[number];
        puts.push(body);
        return json({ ...BASE, ...body, grants: body.grants ?? undefined });
      }
      if (url.includes('permission-set-groups/team/assignments')) return json({ assignments: assigned });
      if (init?.method === 'POST') {
        assigned = [{ userId: 'u1', grantedAt: AT }];
        return json({});
      }
      if (url.includes('permission-sets/ventas/assignments')) return json({ assignments: assigned });
      if (url === '/api/setup/users') return json({ users: USERS });
      if (url === '/api/setup/permission-set-groups') return json({ groups });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ initial }: { initial: PermissionSetDto }) {
  const [set, setSet] = useState(initial);
  return <PermissionSetDetail set={set} onSetUpdated={setSet} onClone={() => {}} onDelete={() => {}} />;
}

async function open(grants: string[], extra: Partial<PermissionSetDto> = {}) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host initial={{ ...BASE, grants, ...extra }} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
  await screen.findByRole('tab', { name: 'Resumen' });
  // The catalogues are loaded once the permission tab lists the apps.
  fireEvent.click(screen.getByRole('tab', { name: /^Permisos/ }));
  await screen.findByRole('table', { name: 'Apps' });
  await within(screen.getByRole('table', { name: 'Apps' })).findByRole('button', { name: 'VantiOS' });
}
const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${name}`) }));
function openApp(app: string) {
  openTab('Permisos');
  const back = screen.queryByRole('button', { name: 'Todas las apps' });
  if (back) fireEvent.click(back);
  fireEvent.click(within(screen.getByRole('table', { name: 'Apps' })).getByRole('button', { name: app }));
}
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  return puts[0];
};

const nameWindow = async (button = 'Editar') => {
  openTab('Resumen');
  fireEvent.click(screen.getByRole('button', { name: button }));
  return within(await screen.findByRole('dialog'));
};

describe('no notes about permissions', () => {
  it('says nothing about grants it does not show, and keeps them through a change', async () => {
    const hidden = ['ghosts:read', 'tool.ghost:execute'];
    await open([...hidden, 'orders:read']);
    openApp('Sellium');
    expect(screen.queryByTestId('unlisted-grants')).toBeNull();
    expect(document.body.textContent).not.toMatch(/esta pantalla no muestra|En naranja/);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Crear Pedido' }));
    expect((await save()).grants).toEqual(expect.arrayContaining(hidden));
  });

  it('the orange marks explain themselves', async () => {
    await open(['orders:read', 'orders:view_all']);
    openApp('Sellium');
    expect(screen.getByRole('checkbox', { name: 'Eliminar Pedido' }).getAttribute('title')).toMatch(/^(Permiso delicado|Primero marcá)/);
    expect(screen.getByRole('combobox', { name: 'Registros de Pedido' }).getAttribute('title')).toBe(
      'Permiso delicado: ve o cambia los registros de otras personas.',
    );
    openApp('Configuración');
    expect(
      screen.getAllByRole('img', { name: 'Permiso delicado: borra datos, alcanza registros de otras personas o no se puede deshacer' }).length,
    ).toBeGreaterThan(0);
  });
});

describe('grants that had no control', () => {
  it.each([
    ['VantiOS', 'Ver consumo', 'tool.vantios-usage:execute'],
    ['Configuración', 'Cambiar la foto de otras personas', 'tool.user-photos:execute'],
    ['Configuración', 'Usar el Laboratorio', 'tool.agent-lab:execute'],
  ])('%s: «%s» switches %s and says it needs «Administrar Configuración»', async (app, label, grant) => {
    await open([]);
    openApp(app);
    const control = screen.getByRole('switch', { name: label });
    expect(control.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(control);
    if (app === 'VantiOS') {
      expect(document.body.textContent).toContain('Para usar «Ver consumo» hace falta «Administrar Configuración».');
    } else {
      expect(screen.getByRole('tabpanel').textContent).toContain('Además hace falta «Administrar Configuración»');
    }
    expect((await save()).grants).toEqual([grant]);
  });
});

describe('name and description from the title', () => {
  it('leaves no box of them in «Resumen»', async () => {
    await open([]);
    openTab('Resumen');
    expect(screen.queryByRole('region', { name: 'Nombre y descripción' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Descripción' })).toBeNull();
    expect(screen.queryByText('Nombre interno')).toBeNull();
  });

  it('opens a window with the two fields and the internal name, and saves only them', async () => {
    await open(['orders:read'], { lastModifiedBy: 'Lucía' });
    const dialog = await nameWindow();
    expect((dialog.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Ventas');
    expect(dialog.getByText('ventas')).toBeTruthy();
    expect(dialog.getByText(/Modificado por Lucía/)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: ' Ventas Norte ' } });
    fireEvent.change(dialog.getByLabelText('Descripción'), { target: { value: '  ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await screen.findByRole('heading', { level: 1, name: 'Ventas Norte' });
    expect(puts).toEqual([{ label: 'Ventas Norte', description: null }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it('keeps the permission changes pending: neither saved nor lost', async () => {
    await open([]);
    openApp('Sellium');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ver Pedido' }));
    const dialog = await nameWindow();
    fireEvent.change(dialog.getByLabelText('Descripción'), { target: { value: 'Otra' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(puts).toEqual([{ label: 'Ventas', description: 'Otra' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(Object.keys(puts[1]!)).toEqual(['grants']);
    expect(puts[1]!.grants).toContain('orders:read');
  });

  it('refuses an empty name and sends nothing', async () => {
    await open([]);
    const dialog = await nameWindow();
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: ' ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Guardar' }));
    expect(dialog.getByText('El nombre no puede quedar vacío.')).toBeTruthy();
    expect(puts).toEqual([]);
  });

  it('asks before throwing away what was typed', async () => {
    await open([]);
    const dialog = await nameWindow();
    fireEvent.change(dialog.getByLabelText('Nombre'), { target: { value: 'X' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByRole('button', { name: 'Descartar' })).toBeTruthy();
    expect(puts).toEqual([]);
  });

  it('a set of the system only shows them', async () => {
    await open([], { managedByRepo: true });
    openTab('Resumen');
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    const dialog = await nameWindow('Ver datos');
    expect(dialog.queryByRole('textbox')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Guardar' })).toBeNull();
    expect(dialog.getByText('Atienden clientes')).toBeTruthy();
    expect(dialog.getByText('ventas')).toBeTruthy();
  });
});

describe('from «Personas» to the person', () => {
  it('the name is a link to their page, keeping the selection and the row menu', async () => {
    assigned = [{ userId: 'u1', grantedAt: AT }];
    await open([]);
    openTab('Personas');
    const link = await screen.findByRole('link', { name: 'Ana' });
    expect(link.getAttribute('href')).toBe('/setup/administracion/users?usuario=u1');
    expect(screen.getByRole('checkbox', { name: 'Seleccionar Ana' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Acciones de «Ana»' })).toBeTruthy();
  });

  it('shows the photo of who has one', async () => {
    assigned = [{ userId: 'u1', grantedAt: AT }];
    await open([]);
    openTab('Personas');
    await screen.findByRole('link', { name: 'Ana' });
    expect(screen.getByRole('tabpanel').querySelector('img')?.getAttribute('src')).toBe('/api/users/u1/photo?v=1');
  });

  it('«Ver el grupo» in «…» asks like every other way out', async () => {
    assigned = [{ userId: 'u1', grantedAt: AT }];
    groups = [{ id: 'g1', key: 'team', label: 'Equipo', componentSets: [{ id: BASE.id, key: 'ventas', label: 'Ventas' }] }];
    await open([]);
    openApp('Sellium');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ver Pedido' }));
    openTab('Personas');
    fireEvent.click(await screen.findByRole('button', { name: 'Acciones de «Ana»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ver el grupo «Equipo»' }));
    expect(await screen.findByRole('dialog', { name: 'Tenés cambios sin guardar' })).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Salir sin guardar' }));
    expect(push).toHaveBeenCalledWith('/setup/administracion/permission-set-groups?key=team');
  });

  it('with unsaved changes it asks before leaving', async () => {
    assigned = [{ userId: 'u1', grantedAt: AT }];
    await open([]);
    openApp('Sellium');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ver Pedido' }));
    openTab('Personas');
    fireEvent.click(await screen.findByRole('link', { name: 'Ana' }));
    expect(await screen.findByRole('dialog', { name: 'Tenés cambios sin guardar' })).toBeTruthy();
    expect(puts).toEqual([]);
  });

  it('the summary names link too', async () => {
    assigned = [{ userId: 'u1', grantedAt: AT }];
    await open([]);
    openTab('Resumen');
    const link = await within(screen.getByRole('region', { name: 'Resumen del conjunto' })).findByRole('link', { name: 'Ana' });
    expect(link.getAttribute('href')).toBe('/setup/administracion/users?usuario=u1');
  });
});
