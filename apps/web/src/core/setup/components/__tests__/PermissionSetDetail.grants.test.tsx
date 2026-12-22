// @vitest-environment jsdom
// S6: the screen changes how grants are shown, never what they are. (a) opening, walking and saving an
// unrelated change sends no grant; (b) every grant of the catalogue can be seen and switched, changing
// what the model changes and nothing else; (c) a grant with no control is kept and announced.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/actionGrants';
import { APP_LEVEL_ACTIONS, CONSOLE_FEATURE_CATALOG, findFeatureForTabSlug } from '../../permissions/featureCatalog';
import { withArconteCatalog } from '../../permissions/arconteFields';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import type { PermissionSetDto } from '../../permissions/types';
import {
  PERM_DEPENDS,
  PERM_LABEL,
  applyFieldLevel,
  applyObjectRow,
  dirtyTabsOf,
  norm,
  objectRowOf,
  rowWithPermission,
  setTabAccess,
  toggleGrant,
  withSeededFields,
} from '../permission-set-detail/model';
import { applyAppAction } from '../permission-set-detail/presentation/appActions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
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

const FIXTURES: Record<string, string[]> = {
  'the everyday set': ['customers:read', 'customers.name:read', 'tab.sellium.chat-console:available', 'tool.chat-console-read:execute', 'setup:manage', 'tool.vantios-orders-confirm:execute'],
  administrators: ['setup:manage', 'tool.vantios:execute', 'tab.sellium.customers:available'],
  'the empty set': [],
  'resources nobody knows': ['ghosts:read', 'ghosts.name:edit', 'tool.ghost:execute', 'assistant_runtime:read', 'app.sellium:visible', 'app.arconte:hidden'],
  'a screen open outside the menu': ['tab.sellium.orders:available', 'tab.arconte.inbox:visible'],
  'modify_all without view_all': ['orders:read', 'orders:modify_all'],
  'an app that is not there any more': ['tab.compras.orders:visible', 'tab.compras.orders:available', 'tool.compras-approve:execute'],
  'a field hidden for reading and editable': ['customers:read', 'customers:edit', 'customers.name:edit'],
  'an object open with no field set': ['visits:read', 'orders:read', 'orders:write'],
};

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
  { id: 'u1', email: 'ana@x.com', displayName: 'Ana', isActive: true },
  { id: 'u2', email: 'bob@x.com', displayName: 'Bob', isActive: true },
];
let assigned: Array<{ userId: string; grantedAt: string }>;
let puts: Array<{ grants?: string[]; description?: string | null; label?: string }>;

beforeEach(() => {
  puts = [];
  assigned = [];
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
      if (init?.method === 'POST') {
        assigned = [{ userId: 'u1', grantedAt: AT }];
        return json({});
      }
      if (url.includes('permission-sets/ventas/assignments')) return json({ assignments: assigned });
      if (url === '/api/setup/users') return json({ users: USERS });
      if (url === '/api/setup/permission-set-groups') return json({ groups: [] });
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
const appNames = () =>
  within(screen.getByRole('table', { name: 'Apps' }))
    .getAllByRole('rowheader')
    .map((cell) => within(cell).getByRole('button').textContent!);
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
  await waitFor(() => expect(puts).toHaveLength(1));
  return puts[0];
};

describe('(a) opening and saving changes no grant', () => {
  it.each(Object.entries(FIXTURES))('%s: walking every tab, app and field panel saves only the description', async (_name, grants) => {
    await open(grants);
    const names = appNames();
    for (const name of names) {
      openApp(name);
      for (const button of screen.queryAllByRole('button', { name: /^Campos de / })) fireEvent.click(button);
      expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    }
    openTab('Personas');
    openTab('Resumen');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Otra' } });
    expect(await save()).toEqual({ label: 'Ventas', description: 'Otra' });
  });

  it('a set managed by the system cannot change any grant', async () => {
    await open(FIXTURES['the everyday set'], { managedByRepo: true });
    for (const name of appNames()) {
      openApp(name);
      for (const role of ['combobox', 'checkbox', 'switch'] as const) {
        for (const control of screen.queryAllByRole(role)) {
          if (/^(Ir a|Mostrar)/.test(control.getAttribute('aria-label') ?? (control as HTMLSelectElement).labels?.[0]?.textContent ?? '')) continue;
          expect((control as HTMLInputElement).disabled).toBe(true);
        }
      }
    }
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });
});

/** Where a grant is switched, what it needs first, and what the model writes for it. */
type Case = {
  name: string;
  app: string;
  needs: string[];
  toggle: (on: boolean) => void;
  apply: (grants: string[], on: boolean) => string[];
};

const appOfObject: Record<string, string> = {
  customers: 'Sellium',
  orders: 'Sellium',
  visits: 'Configuración',
  arconte_documents: 'Arconte',
};
const dependencies = (resource: string, action: ObjectMatrixAction): string[] =>
  PERM_DEPENDS[action].flatMap((d) => [...dependencies(resource, d), `${resource}:${d}`]);

const openFields = (label: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Campos de ${label}:`) }));
const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });

/** Every screen of an object, in any app: they all follow «Ver» into the menu (S17). */
const screensOf = (resource: string) => TABS.filter((t) => t.tabSlug === resource);
const isObjectTab = (tab: (typeof TABS)[number]) => CATALOG.objects.some((o) => o.resource === tab.tabSlug);
const reads = (grants: string[], resource: string) => ['read', 'view_all', 'modify_all'].some((a) => grants.includes(`${resource}:${a}`));

const applyPerm = (resource: string, action: ObjectMatrixAction) => (grants: string[], on: boolean) => {
  const next = applyObjectRow(grants, CATALOG, resource, rowWithPermission(objectRowOf(grants, CATALOG, resource)!, action, on).row).grants;
  const now = reads(next, resource);
  if (now === reads(grants, resource)) return next;
  return screensOf(resource).reduce((all, tab) => setTabAccess(all, tab, { available: now, visible: now }), next);
};

const cases: Case[] = [];
for (const object of CATALOG.objects) {
  const app = appOfObject[object.resource];
  for (const action of OBJECT_MATRIX_ACTIONS) {
    const needs = dependencies(object.resource, action);
    const toggle =
      action === 'view_all' || action === 'modify_all'
        ? (on: boolean) =>
            choose(
              `Registros de ${object.label}`,
              on ? (action === 'view_all' ? 'view' : 'modify') : action === 'view_all' ? 'own' : 'view',
            )
        : () => fireEvent.click(screen.getByRole('checkbox', { name: `${PERM_LABEL[action]} ${object.label}` }));
    // «Cambia los de todos» is one choice over two grants: it needs «view_all» on first.
    cases.push({ name: `${object.resource}:${action}`, app, needs: [...new Set(needs)], toggle, apply: applyPerm(object.resource, action) });
  }
  for (const field of CATALOG.fields.filter((f) => f.resource === object.resource && !f.lockedReason)) {
    cases.push({
      name: `${object.resource}.${field.fieldApiName}`,
      app,
      needs: [`${object.resource}:read`, `${object.resource}:edit`],
      toggle: (on) => {
        openFields(object.label);
        fireEvent.click(screen.getByRole('radio', { name: `${object.label} · ${field.fieldLabel}: ${on ? 'editar' : 'oculto'}` }));
      },
      apply: (grants, on) => applyFieldLevel(grants, CATALOG, object.resource, field.fieldApiName, on ? 'edit' : 'hidden'),
    });
  }
}
for (const tab of TABS) {
  // A screen of an object is only in or out of the menu, and needs «Ver» first (S17).
  if (isObjectTab(tab)) {
    cases.push({
      name: `tab.${tab.appName}.${tab.tabSlug}`,
      app: tab.appLabel,
      needs: [`${tab.tabSlug}:read`],
      toggle: (on) => choose(`En el menú: ${tab.tabLabel}`, on ? 'menu' : 'no'),
      apply: (grants, on) => setTabAccess(grants, tab, { available: on, visible: on }),
    });
    continue;
  }
  cases.push({
    name: `tab.${tab.appName}.${tab.tabSlug}`,
    app: tab.appLabel,
    needs: [],
    toggle: (on) => choose(`Puede entrar a ${tab.tabLabel}`, on ? 'menu' : 'no'),
    apply: (grants, on) => setTabAccess(grants, tab, { available: on, visible: on }),
  });
  cases.push({
    name: `tab.${tab.appName}.${tab.tabSlug} outside the menu`,
    app: tab.appLabel,
    needs: [],
    toggle: (on) => choose(`Puede entrar a ${tab.tabLabel}`, on ? 'hidden' : 'no'),
    apply: (grants, on) => setTabAccess(grants, tab, { available: on, visible: false }),
  });
}
const flip = (label: string) => fireEvent.click(screen.getByRole('switch', { name: label }));
for (const feature of CONSOLE_FEATURE_CATALOG) {
  for (const tab of TABS.filter((t) => findFeatureForTabSlug(t.tabSlug)?.id === feature.id)) {
    for (const action of feature.actions) {
      cases.push({ name: `${action.key} in ${tab.appName}`, app: tab.appLabel, needs: [], toggle: () => flip(action.label), apply: (g, on) => toggleGrant(g, action.key!, on) });
    }
  }
}
for (const action of APP_LEVEL_ACTIONS) {
  const tab = TABS.find((t) => t.appName === action.appName)!;
  const needs = action.dependsOn.flatMap((d) => [...(APP_LEVEL_ACTIONS.find((a) => a.key === d)?.dependsOn ?? []), d]);
  cases.push({ name: action.key, app: tab.appLabel, needs: [...new Set(needs)], toggle: () => flip(action.label), apply: (g, on) => applyAppAction(g, action, on).grants });
}
for (const [key, label] of [['tool.email-mailbox:execute', 'Casillas de correo'], ['tool.login-as:execute', 'Ver como otra persona']] as const) {
  cases.push({ name: key, app: 'Configuración', needs: [], toggle: () => flip(label), apply: (g, on) => toggleGrant(g, key, on) });
}
for (const grant of [...VANTIOS_SETTING_GRANTS, ...ACTIONS]) {
  const app = grant.grantKey === 'tool.external-credentials:execute' ? 'Configuración' : 'VantiOS';
  cases.push({ name: grant.grantKey, app, needs: [], toggle: () => flip(grant.label), apply: (g, on) => toggleGrant(g, grant.grantKey, on) });
}

const expected = (before: string[], after: string[]) =>
  dirtyTabsOf(before, after, CATALOG).includes('datos') ? withSeededFields(after, CATALOG) : norm(after);

describe('(b) every grant of the catalogue can be switched, and only it changes', () => {
  it.each(cases)('$name on', async ({ app, needs, toggle, apply }) => {
    const before = norm(needs);
    await open(before);
    openApp(app);
    toggle(true);
    const after = apply(before, true);
    expect(after).not.toEqual(before);
    expect((await save()).grants).toEqual(expected(before, after));
  });

  it.each(cases)('$name off', async ({ app, needs, toggle, apply }) => {
    const before = apply(norm(needs), true);
    await open(before);
    openApp(app);
    toggle(false);
    const after = apply(before, false);
    expect((await save()).grants).toEqual(expected(before, after));
  });

  it('a console of two apps and data shared by two apps show one value in both', async () => {
    await open([]);
    openApp('Sellium');
    flip('Tomar control');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ver Cliente' }));
    openApp('Arconte');
    expect(screen.getByRole('switch', { name: 'Tomar control' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByRole('checkbox', { name: 'Ver Cliente' }) as HTMLInputElement).checked).toBe(true);
    const grants = (await save()).grants!;
    expect(grants.filter((g) => g === 'tool.chat-console-take-control:execute')).toHaveLength(1);
    expect(grants.filter((g) => g === 'customers:read')).toHaveLength(1);
  });

  it.each([
    ['orders:modify_all without view_all', ['orders:read', 'orders:modify_all'], 'modify_only'],
    ['view_all without read', ['orders:view_all'], 'view'],
  ])('shows «Registros» as it is for %s and leaves it until it is changed', async (_n, grants, value) => {
    await open(grants);
    openApp('Sellium');
    expect((screen.getByRole('combobox', { name: 'Registros de Pedido' }) as HTMLSelectElement).value).toBe(value);
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });
});

describe('(c) a grant with no control is kept and announced', () => {
  it('says how many there are, never their keys, and keeps them through a change', async () => {
    const hidden = ['ghosts:read', 'tool.ghost:execute'];
    await open([...hidden, 'orders:read']);
    const note = screen.getByTestId('unlisted-grants');
    expect(note.textContent).toContain('2 permisos que esta pantalla no muestra');
    expect(note.textContent).not.toMatch(/ghost|tool\./);
    openApp('Sellium');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Crear Pedido' }));
    expect((await save()).grants).toEqual(expect.arrayContaining(hidden));
  });

  it('says nothing when every grant has a control', async () => {
    await open(['orders:read']);
    expect(screen.queryByTestId('unlisted-grants')).toBeNull();
  });
});

describe('(d) bulk controls, people and notes', () => {
  const pickAna = async () => {
    openTab('Personas');
    fireEvent.click(await screen.findByRole('button', { name: 'Asignar personas' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Ana' }));
  };

  it('counts the person just assigned', async () => {
    await open([], { peopleTotal: 0 } as Partial<PermissionSetDto>);
    await pickAna();
    fireEvent.click(screen.getByRole('button', { name: 'Asignar' }));
    await screen.findByText('1 de 1 persona');
    openTab('Resumen');
    expect(screen.getByRole('tabpanel').textContent).toContain('1Persona lo tiene');
  });

  it('keeps in sight whoever is about to be assigned, also while searching', async () => {
    await open([]);
    await pickAna();
    fireEvent.change(screen.getByLabelText('Buscar por nombre o correo'), { target: { value: 'bob' } });
    expect(screen.getByRole('checkbox', { name: 'Ana' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Bob' })).toBeTruthy();
  });

  it('«Permitir todo» never allows an action without what it needs', async () => {
    await open([]);
    openApp('Arconte');
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Mostrar' }).at(-1)!, { target: { value: 'sensitive' } });
    fireEvent.click(screen.getByRole('button', { name: 'Permitir todo' }));
    const grants = screen.queryByRole('button', { name: 'Guardar cambios' }) ? (await save()).grants! : [];
    for (const action of APP_LEVEL_ACTIONS.filter((a) => grants.includes(a.key))) {
      expect(grants).toEqual(expect.arrayContaining([...action.dependsOn]));
    }
  });

  it('«Permitir todo» with everything in sight allows all of it', async () => {
    await open([]);
    openApp('Arconte');
    fireEvent.click(screen.getByRole('button', { name: 'Permitir todo' }));
    const off = within(screen.getByRole('table', { name: 'Acciones' })).getAllByRole('switch').filter((s) => s.getAttribute('aria-checked') !== 'true');
    expect(off).toEqual([]);
  });

  it('says that «Modificar los de todos» was removed', async () => {
    await open(['orders:read', 'orders:modify_all']);
    openApp('Sellium');
    choose('Registros de Pedido', 'own');
    expect(screen.getAllByRole('status').map((n) => n.textContent).join(' ')).toContain('Modificar los de todos');
  });

  it('«Permitir todo» touches exactly what is shown', async () => {
    await open(['ghosts:read']);
    openApp('Sellium');
    fireEvent.change(screen.getByLabelText('Buscar una acción'), { target: { value: 'Tomar control' } });
    fireEvent.click(screen.getByRole('button', { name: 'Permitir todo' }));
    expect((await save()).grants).toEqual(['ghosts:read', 'tool.chat-console-take-control:execute']);
  });

  it.each([
    ['Solo ver', ['customers:read']],
    ['Ver y editar', ['customers:create', 'customers:edit', 'customers:read']],
    ['Control total', OBJECT_MATRIX_ACTIONS.map((a) => `customers:${a}`)],
  ])('the level «%s» writes its own permissions and keeps the rest', async (level, perms) => {
    await open(['setup:manage']);
    openApp('Sellium');
    openFields('Cliente');
    fireEvent.click(screen.getByRole('button', { name: level }));
    const grants = (await save()).grants!;
    // «Ver» also puts every screen of the object in the menu (S17).
    const menu = ['arconte', 'sellium'].flatMap((app) => [`tab.${app}.customers:available`, `tab.${app}.customers:visible`]);
    expect(grants.filter((g) => !g.startsWith('customers.')).sort()).toEqual([...perms, ...menu, 'setup:manage'].sort());
  });

  it.each(['radio', 'todos'])('«Ver» on fields by %s never writes edit', async (how) => {
    await open(['customers:read', 'customers:edit', 'customers.name:read', 'customers.name:edit']);
    openApp('Sellium');
    openFields('Cliente');
    fireEvent.click(
      how === 'radio'
        ? screen.getByRole('radio', { name: 'Cliente · Nombre: ver' })
        : within(screen.getByRole('group', { name: 'Aplicar a todos los campos' })).getByRole('button', { name: 'Ver' }),
    );
    const grants = (await save()).grants!;
    expect(grants).toContain('customers.name:read');
    expect(grants).not.toContain('customers.name:edit');
  });
});

describe('(f) «En el menú» on the screens of an object (S17)', () => {
  const MENU = (app: string, slug: string) => [`tab.${app}.${slug}:available`, `tab.${app}.${slug}:visible`];
  const select = (name: string) => screen.getByRole('combobox', { name }) as HTMLSelectElement;
  const options = (name: string) => [...select(name).options].map((o) => o.textContent);
  const check = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }));
  const tabKeys = (grants: string[]) => grants.filter((g) => g.startsWith('tab.')).sort();

  it('offers Sí and No there, and keeps «Puede entrar» on the other screens', async () => {
    await open(['orders:read']);
    openApp('Sellium');
    expect(options('En el menú: Pedidos')).toEqual(['Sí', 'No']);
    expect(screen.queryByRole('combobox', { name: 'Puede entrar a Pedidos' })).toBeNull();
    expect(options('Puede entrar a Consola')).toEqual(['Sí', 'Sí, fuera del menú', 'No']);
    expect(screen.getByRole('columnheader', { name: 'Entrada y menú' })).toBeTruthy();
  });

  it('cannot be chosen without «Ver», and says why', async () => {
    await open(MENU('sellium', 'orders'));
    openApp('Sellium');
    const menu = select('En el menú: Pedidos');
    expect(menu.disabled).toBe(true);
    expect(menu.value).toBe('no');
    const why = document.getElementById(menu.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe('Primero marcá Ver');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
  });

  it.each(['orders:view_all', 'orders:modify_all'])('%s alone already reads, so it can be chosen', async (grant) => {
    await open([grant]);
    openApp('Sellium');
    expect(select('En el menú: Pedidos').disabled).toBe(false);
    expect(select('En el menú: Pedidos').getAttribute('aria-describedby')).toBeNull();
  });

  it('reads a stored «available» without «visible» as No and does not rewrite it', async () => {
    await open(['orders:read', 'tab.sellium.orders:available']);
    openApp('Sellium');
    expect(select('En el menú: Pedidos').value).toBe('no');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    check('Crear Pedido');
    expect(tabKeys((await save()).grants!)).toEqual(['tab.sellium.orders:available']);
  });

  const notes = () => screen.getAllByRole('status').map((n) => n.textContent).join(' ');
  const BOTH = [...MENU('arconte', 'customers'), ...MENU('sellium', 'customers')];

  it('«Ver» on puts every screen of the object in the menu, off takes them all out, and says which others', async () => {
    await open([]);
    openApp('Sellium');
    check('Ver Cliente');
    expect(select('En el menú: Clientes').value).toBe('menu');
    expect(notes()).toContain('También pasó «En el menú» a Sí en Clientes (Arconte).');
    expect(tabKeys((await save()).grants!)).toEqual(BOTH);
    puts = [];
    check('Ver Cliente');
    expect(notes()).toContain('También pasó «En el menú» a No en Clientes (Arconte).');
    expect(tabKeys((await save()).grants!)).toEqual([]);
  });

  it('names no other screen when none of them changes', async () => {
    await open(['customers:read', ...MENU('sellium', 'customers')]);
    openApp('Sellium');
    check('Ver Cliente');
    expect(notes()).not.toContain('También pasó');
  });

  it('«En el menú» changes only its own row', async () => {
    await open(['customers:read', ...BOTH]);
    openApp('Sellium');
    choose('En el menú: Clientes', 'no');
    expect(notes()).not.toContain('También pasó');
    expect(tabKeys((await save()).grants!)).toEqual(MENU('arconte', 'customers'));
  });

  it.each([
    ['the access level', () => { openFields('Cliente'); fireEvent.click(screen.getByRole('button', { name: 'Solo ver' })); }],
    ['the checkbox', () => check('Ver Cliente')],
  ])('%s reaches the other apps too', async (_how, turnOn) => {
    await open([]);
    openApp('Arconte');
    turnOn();
    expect(notes()).toContain('En el menú» a Sí en Clientes (Sellium).');
    expect(tabKeys((await save()).grants!)).toEqual(BOTH);
  });

  it('«Registros» turning the reading off takes every screen out', async () => {
    await open(['customers:view_all', ...BOTH]);
    openApp('Sellium');
    choose('Registros de Cliente', 'own');
    expect(notes()).toContain('También pasó «En el menú» a No en Clientes (Arconte).');
    expect(tabKeys((await save()).grants!)).toEqual([]);
  });

  it('the access level does the same', async () => {
    await open([]);
    openApp('Sellium');
    openFields('Pedido');
    fireEvent.click(screen.getByRole('button', { name: 'Control total' }));
    expect(tabKeys((await save()).grants!)).toEqual(MENU('sellium', 'orders'));
    puts = [];
    fireEvent.click(screen.getByRole('button', { name: 'Sin acceso' }));
    expect(tabKeys((await save()).grants!)).toEqual([]);
  });

  it('no other change of the data puts back a screen taken out of the menu', async () => {
    await open(['orders:read']);
    openApp('Sellium');
    openFields('Pedido');
    fireEvent.click(screen.getByRole('button', { name: 'Ver y editar' }));
    check('Eliminar Pedido');
    choose('Registros de Pedido', 'modify');
    expect(tabKeys((await save()).grants!)).toEqual([]);
  });
});

describe('(e) the entrance of each app', () => {
  it.each([
    ['Sellium', 'Abrir Sellium', 'app.sellium:visible'],
    ['Arconte', 'Abrir Arconte', 'app.arconte:visible'],
    ['VantiOS', 'Abrir VantiOS', 'tool.vantios:execute'],
    ['Configuración', 'Administrar Configuración', 'setup:manage'],
  ])('%s opens and closes with one switch', async (app, name, key) => {
    await open(['ghosts:read']);
    openApp(app);
    fireEvent.click(screen.getByRole('switch', { name }));
    expect((await save()).grants).toEqual(['ghosts:read', key].sort());
    cleanup();
    puts = [];
    await open(['ghosts:read', key]);
    openApp(app);
    fireEvent.click(screen.getByRole('switch', { name }));
    expect((await save()).grants).toEqual(['ghosts:read']);
  });

  it('opening an app that was closed for them lifts the closing', async () => {
    await open(['app.sellium:hidden', 'app.sellium:visible']);
    openApp('Sellium');
    const enter = screen.getByRole('switch', { name: 'Abrir Sellium' });
    expect(enter.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(enter);
    expect((await save()).grants).toEqual(['app.sellium:visible']);
  });

  it('says it when there are permissions inside an app it does not open', async () => {
    // S17: reading records does not wait for the app; a console action does.
    await open(['tool.chat-console-read:execute']);
    openTab('Permisos');
    expect(screen.getByRole('row', { name: /Sellium/ }).textContent).toContain('No la abre');
    openApp('Sellium');
    expect(screen.getByRole('region', { name: 'Entrada a Sellium' }).textContent).toContain('que no puede usar');
  });

  it('says records open by link when the app is closed, not that they are stuck', async () => {
    await open(['orders:read']);
    openTab('Permisos');
    expect(screen.getByRole('row', { name: /Sellium/ }).textContent).toContain('Parcial');
    openApp('Sellium');
    const entrance = screen.getByRole('region', { name: 'Entrada a Sellium' }).textContent;
    expect(entrance).toContain('Abre pedidos con un enlace, pero no ve la app.');
    expect(entrance).not.toContain('que no puede usar');
  });
});
