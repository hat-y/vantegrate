// «Qué puede hacer» is generated from the grants, the same way for a set, a group and a person.
import { describe, expect, it } from 'vitest';
import type { VantiosActionDto } from '@vantegrate/api-types';
import type { TabCatalogEntry } from '../../../permissions/tabCatalog';
import { APP_WIDE, buildAbilities, canDoNothing, reachedNames } from '../model';

const CATALOG = {
  objects: [
    { resource: 'customers', label: 'Cliente', apiName: 'Customer', isSystem: true },
    { resource: 'orders', label: 'Pedido', apiName: 'Order', isSystem: true },
  ],
  fields: [],
} as never;

const tab = (appName: string, appLabel: string, tabSlug: string, tabLabel: string): TabCatalogEntry =>
  ({ appName, appLabel, tabSlug, tabLabel, tabId: `${appName}-${tabSlug}`, permApp: appName, permTab: tabSlug }) as TabCatalogEntry;
const CONSOLE = tab('sellium', 'Sellium', 'chat-console', 'Consola');
const PANEL = tab('sellium', 'Sellium', 'panel', 'Panel');
const ARCONTE_CONSOLE = tab('arconte', 'Arconte', 'consola', 'Consola');

const abilities = (grants: string[], tabs: TabCatalogEntry[] = [PANEL, CONSOLE], actions: VantiosActionDto[] = []) =>
  buildAbilities({ grants, catalog: CATALOG, tabs, actions });

describe('the data', () => {
  it('lists every object of the catalogue with its level and exactly the permissions it has', () => {
    const { objects } = abilities(['customers:read', 'customers:delete', 'orders:read']);
    expect(objects.map((o) => [o.label, o.level, [...o.can]])).toEqual([
      ['Cliente', 'Personalizado', ['read', 'delete']],
      ['Pedido', 'Solo ver', ['read']],
    ]);
  });

  it('keeps an object without access, with nothing allowed', () => {
    const { objects } = abilities(['customers:read']);
    expect(objects.find((o) => o.label === 'Pedido')).toMatchObject({ level: 'Sin acceso', can: new Set() });
  });
});

describe('the screens', () => {
  it('lists only the screens it opens, whether they are in the menu, and their actions', () => {
    const { screens } = abilities([
      'app.sellium:visible',
      'tab.sellium.chat-console:available',
      'tab.sellium.panel:available',
      'tab.sellium.panel:visible',
      'tool.chat-console-read:execute',
    ]);
    expect(screens).toEqual([
      { id: 'sellium/panel', app: 'Sellium', name: 'Panel', access: 'menu', actions: [] },
      {
        id: 'sellium/chat-console',
        app: 'Sellium',
        name: 'Consola',
        access: 'open',
        actions: [{ label: 'Ver conversaciones', sensitive: false }],
      },
    ]);
  });

  it('says it when the actions of a screen are allowed but nothing opens it', () => {
    const { screens } = abilities(['tool.chat-console-read:execute']);
    expect(screens).toMatchObject([{ name: 'Consola', access: 'closed', actions: [{ label: 'Ver conversaciones' }] }]);
  });

  it('puts the actions of the shared console under the app that opens it, once', () => {
    const { screens } = abilities(
      ['app.arconte:visible', 'tab.arconte.consola:available', 'tool.chat-console-read:execute'],
      [CONSOLE, ARCONTE_CONSOLE],
    );
    expect(screens).toMatchObject([{ app: 'Arconte', name: 'Consola', access: 'open', actions: [{ label: 'Ver conversaciones' }] }]);
  });

  it('gives the actions of a closed console to its first tab, even when the tabs of two apps are mixed', () => {
    const { screens } = abilities(['tool.chat-console-read:execute'], [PANEL, ARCONTE_CONSOLE, CONSOLE]);
    expect(screens).toMatchObject([{ app: 'Arconte', access: 'closed', actions: [{ label: 'Ver conversaciones' }] }]);
  });

  it('gives the actions of an app itself their own row and marks the ones that cannot be undone', () => {
    const { screens } = abilities(['app.arconte:visible', 'arconte_documents:read', 'arconte_documents:delete'], [ARCONTE_CONSOLE]);
    expect(screens).toEqual([
      {
        id: 'arconte/*',
        app: 'Arconte',
        name: APP_WIDE,
        access: null,
        actions: [
          { label: 'Ver documentos', sensitive: false },
          { label: 'Eliminar documentos', sensitive: true },
        ],
      },
    ]);
  });

  it('gathers VantiOS in one row: its functions and its actions, the irreversible ones marked', () => {
    const approve = {
      key: 'arconte.approve_doc',
      app: 'arconte',
      label: 'Aprobar documento',
      description: 'd',
      grantKey: 'tool.vantios-arconte-approve:execute',
      requiredCapability: 'x:y',
      reversible: false,
    } as never;
    const { screens } = abilities(['tool.vantios:execute', 'tool.vantios-arconte-approve:execute', 'tool.vantios-models:execute'], [], [approve]);
    expect(screens).toEqual([
      {
        id: 'vantios/*',
        app: 'VantiOS',
        name: APP_WIDE,
        access: 'menu',
        actions: [{ label: 'Aprobar documento', sensitive: true }],
      },
      // The models page is under Configuración and does not need VantiOS opened; the web asks `setup:manage`.
      { id: 'setup/*', app: 'Configuración', name: APP_WIDE, access: 'closed', actions: [{ label: 'Modelos', sensitive: false }] },
    ]);
  });
});

describe('a screen opens by the rule of the server', () => {
  const CLIENTS = { ...tab('sellium', 'Sellium', 'customers', 'Clientes'), tabId: 'tab-dynamic-Customer' };
  const access = (grants: string[], tabs: TabCatalogEntry[]) =>
    abilities(grants, tabs).screens.map((s) => [s.name, s.access]);

  it('never without the grant of the app, and never when the app is closed for them', () => {
    const inside = ['tab.sellium.panel:available', 'tab.sellium.panel:visible'];
    expect(access(inside, [PANEL])).toEqual([['Panel', 'closed']]);
    expect(access([...inside, 'app.sellium:visible', 'app.sellium:hidden'], [PANEL])).toEqual([['Panel', 'closed']]);
    expect(access([...inside, 'app.sellium:visible'], [PANEL])).toEqual([['Panel', 'menu']]);
  });

  it('with its records and nothing else, when it shows an object', () => {
    // S17: reading opens it; only «visible» puts it in the menu.
    expect(access(['app.sellium:visible', 'customers:read'], [CLIENTS])).toEqual([['Clientes', 'open']]);
    expect(access(['app.sellium:visible', 'customers:read', 'tab.sellium.customers:visible'], [CLIENTS])).toEqual([['Clientes', 'menu']]);
    expect(access(['app.sellium:visible', 'tab.sellium.customers:visible', 'tab.sellium.customers:available'], [CLIENTS])).toEqual([
      ['Clientes', 'closed'],
    ]);
  });

  it('the console needs its own reading grant', () => {
    expect(access(['app.sellium:visible', 'tab.sellium.chat-console:available'], [CONSOLE])).toEqual([['Consola', 'closed']]);
  });

  it('VantiOS is one row that opens only with its own grant', () => {
    expect(access(['tool.vantios-models:execute'], [])).toEqual([[APP_WIDE, 'closed']]);
    expect(access(['tool.vantios:execute'], [])).toEqual([[APP_WIDE, 'menu']]);
  });
});

describe('in one line', () => {
  it('names what the grants reach, once each', () => {
    const some = abilities(['orders:read', 'tab.sellium.panel:available', 'tab.sellium.chat-console:available']);
    expect(reachedNames(some)).toEqual(['Pedido', 'Sellium']);
    expect(canDoNothing(some)).toBe(false);
    expect(canDoNothing(abilities([]))).toBe(true);
  });
});

// S17: the screen of an object opens by reading it; its tab key only says whether it is in the menu.
describe('the screens of an object', () => {
  const CLIENTS = { ...tab('sellium', 'Sellium', 'customers', 'Clientes'), tabId: 'tab-dynamic-Customer' };
  const access = (grants: string[]) =>
    abilities(['app.sellium:visible', ...grants], [CLIENTS]).screens.map((s) => s.access);

  it.each(['customers:read', 'customers:view_all', 'customers:modify_all'])('%s opens it, outside the menu', (grant) => {
    expect(access([grant])).toEqual(['open']);
    expect(access([grant, 'tab.sellium.customers:available'])).toEqual(['open']);
  });

  it('is in the menu only with «visible»', () => {
    expect(access(['customers:read', 'tab.sellium.customers:visible'])).toEqual(['menu']);
  });

  it('does not open with the tab alone', () => {
    expect(access(['tab.sellium.customers:available', 'tab.sellium.customers:visible'])).toEqual(['closed']);
  });

  it('takes a tab only named like the object for an ordinary one', () => {
    const named = tab('sellium', 'Sellium', 'customers', 'Clientes');
    const of = (grants: string[]) =>
      abilities(['app.sellium:visible', ...grants], [named]).screens.map((s) => s.access);
    expect(of(['customers:read'])).toEqual([]);
    expect(of(['tab.sellium.customers:available'])).toEqual(['open']);
  });

  it('follows the object of a tab named otherwise', () => {
    const buyers = { ...tab('sellium', 'Sellium', 'buyers', 'Compradores'), tabId: 'tab-dynamic-Customer' };
    const twins = abilities(['app.sellium:visible', 'customers:read'], [CLIENTS, buyers]).screens;
    expect(twins.map((s) => [s.name, s.access])).toEqual([['Clientes', 'open'], ['Compradores', 'open']]);
  });
});
