// @vitest-environment jsdom
// What the permission screens say has to match what the server and the web let a person do: who asks for
// «Administrar Configuración», what works without opening VantiOS, and what is never allowed in bulk.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { VantiosActionDto } from '@vantegrate/api-types';
import { buildAbilities, canDoNothing } from '../abilities/model';
import { summarize } from '../../users/summary';
import { plainLine } from '../../users/abilities';
import { buildApps, SETUP_APP, VANTIOS_APP } from '../permission-set-detail/catalogue';
import { appStats } from '../permission-set-detail/controls';
import { setFigures } from '../permission-set-detail/summaryFigures';
import { AbilitiesSection } from '../abilities/AbilitiesSection';
import { PermissionsTab } from '../permission-set-detail/PermissionsTab';
import { grantPhrase } from '../permission-set-groups/grantPhrase';
import { effectiveResult } from '../permission-set-groups/effective';
import { takesNothing } from '../permission-set-groups/grantPhrase';
import { grantsToMatrix } from '../../permissions/grantsMatrix';
import { APP_LEVEL_ACTIONS } from '../../permissions/featureCatalog';

afterEach(cleanup);

const catalog = {
  objects: [{ resource: 'obras', label: 'Obras', apiName: 'Obra', isSystem: false }],
  fields: [],
};
const tabs = [
  { tabId: 't-panel', tabSlug: 'panel', tabLabel: 'Panel', appName: 'sellium', appLabel: 'Sellium', permApp: 'sellium', permTab: 'panel' },
];
const vantios: VantiosActionDto[] = [];
const apps = buildApps({ catalog, tabs, vantios });

const MODELS = 'tool.vantios-models:execute';
const CONVERSATIONS = 'tool.vantios-conversations:execute';
const CREDENTIALS = 'tool.external-credentials:execute';
const MAILBOX = 'tool.email-mailbox:execute';
const LOGIN_AS = 'tool.login-as:execute';

const abilitiesOf = (grants: string[], vantiosAbsent = false) =>
  buildAbilities({ grants, catalog, tabs, actions: vantios, vantiosAbsent });
const figuresOf = (grants: string[]) => setFigures(abilitiesOf(grants), apps, grants);
const rows = (grants: string[]) => new Map(grantsToMatrix(grants, catalog.objects).map((r) => [r.resource, r]));
const statsOf = (id: string, grants: string[]) => appStats(apps.find((a) => a.id === id)!, grants, rows(grants));
const linesOf = (grants: string[], vantiosAbsent = false) =>
  summarize(abilitiesOf(grants, vantiosAbsent), ['Sellium', 'VantiOS']);
const titled = (grants: string[], title: string) => linesOf(grants).find((l) => l.title === title);

describe('«Administrar Configuración» is something a person can do', () => {
  const grants = ['setup:manage'];

  it('is stated in the summary and counts as sensitive', () => {
    expect(canDoNothing(abilitiesOf(grants))).toBe(false);
    expect(titled(grants, 'Administra Configuración')).toEqual({
      allowed: true,
      title: 'Administra Configuración',
      detail: 'Personas, permisos y datos de la empresa',
    });
    const figures = figuresOf(grants);
    expect(figures.can.map((l) => l.title)).toEqual(['Administra Configuración']);
    expect(figures.sensitive).toEqual({ total: 1, hint: '1 en acciones' });
    expect(statsOf(SETUP_APP, grants).sensitive).toBe(1);
    expect(plainLine('set', 'admin', { setGrants: { admin: grants }, groupParts: {} } as never, { catalog, tabs, actions: vantios })).toBe(
      'Permite trabajar con Configuración.',
    );
  });
});

describe('pages of Configuración do not need VantiOS', () => {
  const grants = ['setup:manage', MODELS, CONVERSATIONS, CREDENTIALS];

  it('lists them under Configuración, never as something held inside a closed VantiOS', () => {
    expect(titled(grants, 'Administra Configuración')?.detail).toBe(
      'Personas, permisos y datos de la empresa, Credenciales externas, Modelos y Conversaciones',
    );
    expect(titled(grants, 'No entra a VantiOS')?.detail).toBeUndefined();
    expect(statsOf(VANTIOS_APP, grants).access).toBe('Parcial');
  });

  it('says «Administrar Configuración» is missing to reach them', () => {
    const without = [MODELS, LOGIN_AS];
    expect(titled(without, 'No entra a Configuración')?.detail).toBe(
      'Para usar Modelos y Ver como otra persona hace falta «Administrar Configuración»',
    );
    expect(statsOf(VANTIOS_APP, without).access).toBe('Parcial');
    expect(statsOf(SETUP_APP, without).access).toBe('No la abre');
  });

  it('keeps the grants that do need VantiOS closed without it', () => {
    const knowledge = ['tool.vantios-knowledge:execute'];
    expect(titled(knowledge, 'No entra a VantiOS')?.detail).toBe('Tiene permisos adentro que así no puede usar');
    expect(statsOf(VANTIOS_APP, knowledge).access).toBe('No la abre');
  });

  const tab = (open: string, grants: string[]) =>
    render(
      <PermissionsTab
        apps={apps}
        open={apps.find((a) => a.id === open)!}
        tabs={tabs}
        catalog={catalog}
        grants={grants}
        baseGrants={grants}
        locked={false}
        loading={false}
        onOpen={() => {}}
        onChange={() => {}}
      />,
    );

  it('names what is missing at the entrance of the app that holds the switch', () => {
    tab(VANTIOS_APP, [MODELS]);
    expect(screen.getByText('Para usar «Modelos» hace falta «Administrar Configuración».')).toBeTruthy();
    expect(screen.queryByText(/Hoy tiene permisos adentro/)).toBeNull();
    cleanup();
    tab(VANTIOS_APP, [MODELS, 'setup:manage']);
    expect(screen.queryByText(/^Para usar .*hace falta «Administrar Configuración»\.$/)).toBeNull();
    expect(screen.queryByText(/Hoy tiene permisos adentro/)).toBeNull();
    cleanup();
    tab(VANTIOS_APP, ['tool.vantios-knowledge:execute']);
    expect(screen.getByText('Hoy tiene permisos adentro que no puede usar.')).toBeTruthy();
  });

  it('has no bulk grant in Configuración, and keeps it in the other apps', () => {
    tab(SETUP_APP, []);
    expect(screen.queryByRole('button', { name: 'Permitir todo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar todo' })).toBeNull();
    cleanup();
    tab(VANTIOS_APP, []);
    expect(screen.queryByRole('button', { name: 'Permitir todo' })).toBeNull();
    cleanup();
    const arconte = buildApps({ catalog, tabs: [{ ...tabs[0]!, appName: 'arconte', appLabel: 'Arconte' }], vantios });
    render(
      <PermissionsTab apps={arconte} open={arconte[0]!} tabs={tabs} catalog={catalog} grants={[]} baseGrants={[]} locked={false} loading={false} onOpen={() => {}} onChange={() => {}} />,
    );
    expect(screen.getByRole('button', { name: 'Permitir todo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Quitar todo' })).toBeTruthy();
  });

  it('words «Ver como» and the mailboxes by what they really allow', () => {
    const setup = apps.find((a) => a.id === SETUP_APP)!;
    const of = (key: string) => setup.actions.find((a) => a.key === key)!;
    expect(of(LOGIN_AS)).toMatchObject({
      sensitive: true,
      hint: 'Actuar como otra persona, con sus permisos: lo que hagás es de verdad y queda registrado. Además hace falta «Administrar Configuración».',
    });
    expect(of(MAILBOX)).toMatchObject({
      sensitive: true,
      hint: 'Crear, cambiar y borrar las casillas que reciben documentos, y ver los mails que llegan (quién escribe y el asunto). Además hace falta «Administrar Configuración».',
    });
    expect(figuresOf([MAILBOX]).sensitive.total).toBe(1);
  });
});

describe('data without a screen does not close Configuración', () => {
  const grants = ['obras:read', 'obras:delete'];

  it('is neither closed nor unusable', () => {
    expect(statsOf(SETUP_APP, grants).access).toBe('Parcial');
    expect(linesOf(grants).some((l) => l.title === 'No entra a Configuración')).toBe(false);
    render(
      <PermissionsTab apps={apps} open={apps.find((a) => a.id === SETUP_APP)!} tabs={tabs} catalog={catalog} grants={grants} baseGrants={grants} locked={false} loading={false} onOpen={() => {}} onChange={() => {}} />,
    );
    expect(screen.queryByText(/Hoy tiene permisos adentro/)).toBeNull();
  });
});

describe('an organization without VantiOS', () => {
  const grants = ['tool.vantios:execute', MODELS, 'tool.vantios-knowledge:execute', CREDENTIALS, 'setup:manage'];

  it('is not said to use it, nor anything of it', () => {
    const lines = linesOf(grants, true);
    expect(lines.map((l) => l.title)).not.toContain('Usa VantiOS');
    expect(lines.find((l) => l.title === 'Administra Configuración')?.detail).toBe(
      'Personas, permisos y datos de la empresa y Credenciales externas',
    );
    expect(canDoNothing(abilitiesOf(['tool.vantios:execute'], true))).toBe(true);
    expect(linesOf(['tool.vantios:execute']).map((l) => l.title)).toContain('Usa VantiOS');
  });
});

describe('the line of a set in the page of a person', () => {
  const lineOf = (grants: string[]) =>
    plainLine('set', 'x', { setGrants: { x: grants }, groupParts: {} } as never, { catalog, tabs, actions: vantios });

  it.each([
    [[LOGIN_AS], 'Tiene permisos de Configuración, pero no deja entrar.'],
    [[MAILBOX], 'Tiene permisos de Configuración, pero no deja entrar.'],
    [[MODELS], 'Tiene permisos de Configuración, pero no deja entrar.'],
    [['tool.vantios-knowledge:execute'], 'Tiene permisos de VantiOS, pero no deja entrar.'],
    [['tab.sellium.panel:available'], 'Tiene permisos de Sellium, pero no deja entrar.'],
    [[LOGIN_AS, 'tool.vantios:execute'], 'Permite trabajar con VantiOS.'],
    [[LOGIN_AS, 'setup:manage'], 'Permite trabajar con Configuración.'],
    [[], 'Todavía no da ningún permiso.'],
  ])('%j reads «%s»', (grants, line) => {
    expect(lineOf(grants)).toBe(line);
  });
});

describe('what VantiOS can only do for who manages Configuración', () => {
  const READ_USERS = 'tool.vantios-users-read:execute';

  it('is not said to be usable without it', () => {
    const without = ['tool.vantios:execute', READ_USERS];
    expect(titled(without, 'Usa VantiOS')?.detail).toBeUndefined();
    expect(titled(without, 'No entra a Configuración')?.detail).toBe(
      'Para usar Consultar usuarios hace falta «Administrar Configuración»',
    );
    expect(titled([...without, 'setup:manage'], 'Usa VantiOS')?.detail).toBe('Consultar usuarios');
    const create = { key: 'users.create', grantKey: 'tool.vantios-users-create:execute', app: 'users', label: 'Crear usuario', description: '', reversible: false } as VantiosActionDto;
    const built = buildAbilities({ grants: ['tool.vantios:execute', create.grantKey], catalog, tabs, actions: [create] });
    expect(summarize(built, ['VantiOS']).find((l) => l.title === 'No entra a Configuración')?.detail).toBe(
      'Para usar Crear usuario hace falta «Administrar Configuración»',
    );
  });
});

describe('the phrase of a closed app', () => {
  it('is a known one', () => {
    expect(grantPhrase('app.sellium:hidden', { catalog, tabs, actions: vantios })).toBe('Tener cerrada la app Sellium');
  });
});

describe('actions that also need Configuración', () => {
  it('call it by the name of its switch', () => {
    const also = APP_LEVEL_ACTIONS.filter((a) => a.hint.includes('Además hace falta'));
    expect(also).toHaveLength(3);
    for (const action of also) expect(action.hint).toMatch(/Además hace falta «Administrar Configuración»\.$/);
  });
});

describe('a screen of an object (S17)', () => {
  const screens = [
    { ...tabs[0]!, tabId: 'tab-dynamic-Obra', tabSlug: 'obras', tabLabel: 'Obras', permTab: 'obras' },
  ];
  const ctx = { catalog, tabs: screens, actions: vantios };
  const sellium = buildApps({ catalog, tabs: screens, vantios }).find((a) => a.id === 'sellium')!;
  const count = (grants: string[]) => appStats(sellium, grants, rows(grants)).screens;
  const AVAILABLE = 'tab.sellium.obras:available';
  const VISIBLE = 'tab.sellium.obras:visible';

  it('counts as entered by reading the object, whatever its tab keys say', () => {
    expect(count(['obras:read'])).toBe('1 de 1');
    expect(count(['obras:view_all'])).toBe('1 de 1');
    expect(count([AVAILABLE, VISIBLE])).toBe('0 de 1');
  });

  it('is named by the menu, never by entering', () => {
    expect(grantPhrase(VISIBLE, ctx)).toBe('Ver Obras (Sellium) en el menú');
    expect(grantPhrase(AVAILABLE, ctx)).toBe('Tener Obras (Sellium) en el menú (no cambia nada por sí solo)');
    expect(grantPhrase('tab.sellium.panel:available', { catalog, tabs, actions: vantios })).toBe('Abrir Panel (Sellium)');
  });

  it('offers no exception that would take nothing away, and reports none', () => {
    expect(takesNothing(AVAILABLE, ctx)).toBe(true);
    expect(takesNothing(VISIBLE, ctx)).toBe(false);
    expect(takesNothing('tab.sellium.panel:available', { catalog, tabs, actions: vantios })).toBe(false);
    const result = effectiveResult({
      grantLists: [['obras:read', AVAILABLE, VISIBLE]],
      mutes: [AVAILABLE, VISIBLE],
      exceptionLabel: 'Sin menú',
      ctx,
    });
    expect(result.cut.map((c) => c.text)).toEqual(['No pueden ver Obras (Sellium) en el menú']);
  });
});

// S17 over L18, only for screens of an object: the app grant shows the app, reading the object opens the data.
describe('records of an object with the app closed (S17)', () => {
  const marked = { ...tabs[0]!, tabId: 'tab-dynamic-Order', tabSlug: 'orders', tabLabel: 'Pedidos', permTab: 'orders' };
  const screens = [marked, tabs[0]!];
  const catalog = { objects: [{ resource: 'orders', label: 'Pedidos', apiName: 'Order', isSystem: true }], fields: [] };
  const rows = (grants: string[]) => new Map(grantsToMatrix(grants, catalog.objects).map((r) => [r.resource, r]));
  const ctx = { catalog, tabs: screens, actions: vantios };
  const built = buildApps({ catalog, tabs: screens, vantios });
  const figures = (grants: string[]) => setFigures(able(grants), built, grants);
  const sellium = built.find((a) => a.id === 'sellium')!;
  const MENU = ['tab.sellium.orders:available', 'tab.sellium.orders:visible'];
  const PANEL = 'tab.sellium.panel:available';
  const EVERY = ['orders:read', 'orders:create', 'orders:edit', 'orders:delete', ...MENU];
  const OPEN = 'app.sellium:visible';
  const stats = (grants: string[]) => appStats(sellium, grants, rows(grants));
  const able = (grants: string[]) => buildAbilities({ grants, ...ctx });
  const lines = (grants: string[]) => summarize(able(grants), ['Sellium']).filter((l) => !/^(Ve|Crea|Edita)/.test(l.title));
  const line = (grants: string[]) => plainLine('set', 'x', { setGrants: { x: grants }, groupParts: {} } as never, ctx);
  const box = (grants: string[]) => {
    cleanup();
    render(
      <PermissionsTab apps={built} open={sellium} tabs={screens} catalog={catalog} grants={grants} baseGrants={grants} locked={false} loading={false} onOpen={() => {}} onChange={() => {}} />,
    );
    return screen.getByRole('region', { name: 'Entrada a Sellium' }).textContent!;
  };
  const LINK = 'Abre pedidos con un enlace, pero no ve la app. «En el menú» no tiene efecto así.';
  const STUCK = 'Hoy tiene permisos adentro que no puede usar.';

  it('is «Parcial», never «No la abre» nor «Completo», with only object grants', () => {
    expect(stats(['orders:read'])).toMatchObject({ access: 'Parcial', screens: '1 de 2' });
    expect(stats(MENU).access).toBe('Parcial');
    expect(stats(EVERY).access).toBe('Parcial');
    expect(stats([PANEL]).access).toBe('No la abre');
    expect(stats([...EVERY, PANEL]).access).toBe('No la abre');
    expect(stats([...EVERY, PANEL, ...sellium.actions.map((a) => a.key), OPEN]).access).toBe('Completo');
  });

  it('is not «Completo» with the app closed, even when object screens are all the app has', () => {
    const only = buildApps({ catalog, tabs: [{ ...marked, appName: 'compras', appLabel: 'Compras' }], vantios }).find((a) => a.id === 'compras')!;
    const all = ['orders:read', 'orders:create', 'orders:edit', 'orders:delete'];
    expect(appStats(only, all, rows(all)).access).toBe('Parcial');
    expect(appStats(only, [...all, 'app.compras:visible'], rows(all)).access).toBe('Completo');
  });

  it('keeps the data line and says the app is not seen', () => {
    expect(summarize(able(['orders:read']), ['Sellium'])).toEqual([
      expect.objectContaining({ title: 'Ve: Pedidos' }),
      { allowed: false, title: 'No ve la app Sellium', detail: 'Abre pedidos con un enlace' },
    ]);
    expect(lines(['orders:read', PANEL])).toEqual([
      { allowed: false, title: 'No ve la app Sellium', detail: 'Abre pedidos con un enlace. Lo demás de adentro no lo puede usar' },
    ]);
    expect(lines([PANEL])).toEqual([
      { allowed: false, title: 'No entra a Sellium', detail: 'Tiene permisos adentro que así no puede usar' },
    ]);
    expect(figures(['orders:read']).cannot).toContainEqual(
      expect.objectContaining({ title: 'Ver la app Sellium' }),
    );
    expect(line(['orders:read'])).toBe('Permite trabajar con Pedidos.');
  });

  it('does not take the menu of an object screen alone for something stuck', () => {
    expect(lines(MENU)).toEqual([{ allowed: false, title: 'No entra a Sellium', detail: undefined }]);
    expect(line(MENU)).toBe('Todavía no da ningún permiso.');
    expect(canDoNothing(able(MENU))).toBe(true);
  });

  it('says in the table of the person that the screen opens by link', () => {
    render(<AbilitiesSection hint="" emptyText="Nada" abilities={able(['orders:read'])} />);
    expect(screen.getAllByText('Con un enlace, sin la app').length).toBeGreaterThan(0);
    expect(screen.queryByText('No puede abrirla')).toBeNull();
  });

  it('says it once at the entrance of the app', () => {
    expect(box(['orders:read', ...MENU])).toContain(LINK);
    expect(box(['orders:read']).split(LINK)).toHaveLength(2);
    expect(box(['orders:read'])).not.toContain(STUCK);
    expect(box(MENU)).not.toContain(STUCK);
    expect(box(MENU)).not.toContain('con un enlace');
    expect(box([PANEL])).toContain(STUCK);
    expect(box(['orders:read', PANEL])).toContain(`${LINK} ${STUCK}`);
    expect(box(['orders:read', OPEN])).not.toContain('con un enlace');
  });
});

// A custom object has no record page of its own: without the app there is no way to its records.
describe('records of an object without a page, with the app closed (S17)', () => {
  const custom = { ...tabs[0]!, tabId: 'tab-dynamic-Obra', tabSlug: 'obras', tabLabel: 'Obras', permTab: 'obras' };
  const order = { ...tabs[0]!, tabId: 'tab-dynamic-Order', tabSlug: 'orders', tabLabel: 'Pedidos', permTab: 'orders' };
  const both = {
    objects: [...catalog.objects, { resource: 'orders', label: 'Pedidos', apiName: 'Order', isSystem: true }],
    fields: [],
  };
  const screens = [custom, order];
  const ctx = { catalog: both, tabs: screens, actions: vantios };
  const built = buildApps({ catalog: both, tabs: screens, vantios });
  const sellium = built.find((a) => a.id === 'sellium')!;
  const map = (grants: string[]) => new Map(grantsToMatrix(grants, both.objects).map((r) => [r.resource, r]));
  const able = (grants: string[]) => buildAbilities({ grants, ...ctx });
  const closed = (grants: string[]) => summarize(able(grants), ['Sellium']).find((l) => !l.allowed);
  const box = (grants: string[]) => {
    cleanup();
    render(
      <PermissionsTab apps={built} open={sellium} tabs={screens} catalog={both} grants={grants} baseGrants={grants} locked={false} loading={false} onOpen={() => {}} onChange={() => {}} />,
    );
    return screen.getByRole('region', { name: 'Entrada a Sellium' }).textContent!;
  };

  it('never says they open by link, and says the screens need the app', () => {
    expect(closed(['obras:read'])).toEqual({ allowed: false, title: 'No ve la app Sellium', detail: 'Para ver obras hace falta la app' });
    expect(closed(['obras:read', 'orders:read'])?.detail).toBe('Abre pedidos con un enlace. Para ver obras hace falta la app');
    expect(box(['obras:read'])).toContain('No ve la app, y para ver obras la necesita. «En el menú» no tiene efecto así.');
    expect(box(['obras:read'])).not.toContain('enlace');
    expect(box(['obras:read'])).not.toContain('que no puede usar');
    expect(box(['obras:read', 'orders:read'])).toContain(
      'Abre pedidos con un enlace, pero no ve la app. Para ver obras hace falta la app. «En el menú» no tiene efecto así.',
    );
  });

  it('says in the table of the person that it cannot be opened', () => {
    cleanup();
    render(<AbilitiesSection hint="" emptyText="Nada" abilities={able(['obras:read'])} />);
    expect(screen.getAllByText('No puede abrirla').length).toBeGreaterThan(0);
    expect(screen.queryByText('Con un enlace, sin la app')).toBeNull();
  });

  it('counts as waiting for the app, and its menu keys alone do not', () => {
    const access = (grants: string[]) => appStats(sellium, grants, map(grants)).access;
    expect(access(['obras:read'])).toBe('No la abre');
    expect(access(['orders:read'])).toBe('Parcial');
    expect(access(['obras:read', 'orders:read'])).toBe('No la abre');
    expect(access(['tab.sellium.obras:available', 'tab.sellium.obras:visible'])).toBe('Parcial');
    expect(access(['obras:read', 'app.sellium:visible'])).toBe('Parcial');
  });
});
