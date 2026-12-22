import type { VantiosActionDto } from '@vantegrate/api-types';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/actionGrants';
import {
  APP_LEVEL_ACTIONS,
  featureGrantKey,
  findFeatureForTabSlug,
} from '../../permissions/featureCatalog';
import { grantsToMatrix, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { findTabsForResource, grantsToTabMatrix, type TabCatalogEntry } from '../../permissions/tabCatalog';
import { CONFIG_PAGE_GRANTS, isEntered, VANTIOS_PAGE_GRANTS } from '../../permissions/entrances';
import { SETUP_ACTIONS } from '../permission-set-detail/catalogue';
import { levelLabel, levelOfRow, onPerms } from '../permission-set-detail/model';

/** What some grants allow over the records of one object. */
export type ObjectAbility = {
  resource: string;
  label: string;
  /** «Solo ver», «Control total»… */
  level: string;
  can: ReadonlySet<ObjectMatrixAction>;
};

export type ScreenAction = { label: string; sensitive: boolean };

/** What some grants allow in one screen of an app, or in the app as a whole. */
export type ScreenAbility = {
  id: string;
  app: string;
  name: string;
  /** `null`: the row is not a screen (the actions of the app itself, VantiOS). */
  access: 'menu' | 'open' | 'closed' | null;
  actions: ScreenAction[];
};

export type Abilities = { objects: ObjectAbility[]; screens: ScreenAbility[] };

export const APP_WIDE = 'Toda la app';
/** The row of Configuración. */
export const SETUP_ROW = 'setup/*';

/**
 * What a list of grants really lets someone do, ready to show: every object of the catalogue, and only
 * the screens and actions they have. A set, a group and a person all go through here. A screen opens by
 * the rule of the server (core-api/src/navigation.rs): the app is open to them and, for a screen of an
 * object, they read its records; for the console, they read it; for the rest, its own grant.
 */
export function buildAbilities(input: {
  grants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  actions: ReadonlyArray<VantiosActionDto>;
  /** The organization has no VantiOS, as told by the server. */
  vantiosAbsent?: boolean;
}): Abilities {
  const { grants, catalog, tabs, actions, vantiosAbsent = false } = input;
  const held = new Set(grants);

  const objects = grantsToMatrix(grants, catalog.objects).map(
    (row): ObjectAbility => ({
      resource: row.resource,
      label: row.label,
      level: levelLabel(levelOfRow(row)),
      can: new Set(onPerms(row)),
    }),
  );

  const dataOf = new Map<string, ObjectAbility>();
  for (const object of catalog.objects) {
    const ability = objects.find((o) => o.resource === object.resource);
    for (const app of new Set(tabs.map((t) => t.appName))) {
      const [tab] = findTabsForResource(tabs.filter((t) => t.appName === app), object.resource, object.apiName);
      if (tab && ability) dataOf.set(tab.tabId, ability);
    }
  }
  const tabRows = grantsToTabMatrix(grants, tabs).map((row) => {
    const data = dataOf.get(row.tabId);
    const feature = findFeatureForTabSlug(row.tabSlug);
    const usable = data
      ? data.can.has('read') || data.can.has('view_all') || data.can.has('modify_all')
      : row.available && (!feature || held.has(featureGrantKey(feature.resource, 'read')));
    const opens = usable && isEntered(held, row.appName);
    return { ...row, given: row.available, available: opens, visible: opens && (data !== undefined || row.visible) };
  });
  const openFeatures = new Set<string>();
  for (const row of tabRows) {
    const feature = row.available ? findFeatureForTabSlug(row.tabSlug) : undefined;
    if (feature) openFeatures.add(feature.id);
  }

  // One console can be a tab of two apps: its actions go with the tab that opens it, and only when no
  // tab does, once, with the first one of the catalogue.
  const closedOwner = new Map<string, string>();
  for (const row of tabRows) {
    const feature = findFeatureForTabSlug(row.tabSlug);
    if (feature && !openFeatures.has(feature.id) && !closedOwner.has(feature.id)) {
      closedOwner.set(feature.id, `${row.appName}/${row.tabSlug}`);
    }
  }

  const screens: ScreenAbility[] = [];
  const appNames = [...new Set(tabs.map((t) => t.appName))];
  for (const appName of appNames) {
    for (const row of tabRows.filter((r) => r.appName === appName)) {
      const feature = findFeatureForTabSlug(row.tabSlug);
      const doing = feature
        ? feature.actions.filter((a) => held.has(featureGrantKey(feature.resource, a.action)))
        : [];
      const id = `${row.appName}/${row.tabSlug}`;
      const here =
        feature !== undefined && doing.length > 0 && (row.available || closedOwner.get(feature.id) === id);
      if (!row.available && !row.given && !here) continue;
      screens.push({
        id,
        app: row.appLabel,
        name: row.tabLabel,
        access: !row.available ? 'closed' : row.visible ? 'menu' : 'open',
        actions: here ? doing.map((a) => ({ label: a.label, sensitive: false })) : [],
      });
    }
    const own = APP_LEVEL_ACTIONS.filter((a) => a.appName === appName && held.has(a.key));
    if (own.length > 0) {
      screens.push({
        id: `${appName}/*`,
        app: tabs.find((t) => t.appName === appName)!.appLabel,
        name: APP_WIDE,
        // Every route of Arconte asks for the app as well.
        access: appName === 'arconte' && !isEntered(held, appName) ? 'closed' : null,
        actions: own.map((a) => ({ label: a.label, sensitive: a.sensitive })),
      });
    }
  }

  const manages = isEntered(held, 'setup');
  const usesVantios = isEntered(held, 'vantios');
  // VantiOS reads and creates users only for who manages Configuración: without it, that is what is missing.
  const ofUsers = (key: string, app?: string) => key === 'tool.vantios-users-read:execute' || app === 'users';
  const outOfReach = (key: string, app?: string) => usesVantios && !manages && ofUsers(key, app);

  const vantios: ScreenAction[] = [
    ...VANTIOS_SETTING_GRANTS.filter(
      (g) => !CONFIG_PAGE_GRANTS.has(g.grantKey) && held.has(g.grantKey) && !outOfReach(g.grantKey),
    ).map((g) => ({
      label: g.label,
      sensitive: false,
    })),
    ...actions
      .filter((a) => held.has(a.grantKey) && !outOfReach(a.grantKey, a.app))
      .map((a) => ({ label: a.label, sensitive: !a.reversible })),
  ];
  if (!vantiosAbsent && (vantios.length > 0 || usesVantios)) {
    screens.push({ id: 'vantios/*', app: 'VantiOS', name: APP_WIDE, access: usesVantios ? 'menu' : 'closed', actions: vantios });
  }

  const pages: ScreenAction[] = [
    ...VANTIOS_SETTING_GRANTS.filter(
      (g) => CONFIG_PAGE_GRANTS.has(g.grantKey) && !(vantiosAbsent && VANTIOS_PAGE_GRANTS.has(g.grantKey)),
    ).map((g) => ({ key: g.grantKey, label: g.label, sensitive: false })),
    ...SETUP_ACTIONS,
    ...(vantiosAbsent
      ? []
      : [
          ...VANTIOS_SETTING_GRANTS.filter((g) => outOfReach(g.grantKey)).map((g) => ({ key: g.grantKey, label: g.label, sensitive: false })),
          ...actions.filter((a) => outOfReach(a.grantKey, a.app)).map((a) => ({ key: a.grantKey, label: a.label, sensitive: !a.reversible })),
        ]),
  ]
    .filter((p) => held.has(p.key))
    .map(({ label, sensitive }) => ({ label, sensitive }));
  if (manages || pages.length > 0) {
    screens.push({
      id: SETUP_ROW,
      app: 'Configuración',
      name: APP_WIDE,
      access: manages ? 'menu' : 'closed',
      actions: manages ? [{ label: 'Personas, permisos y datos de la empresa', sensitive: true }, ...pages] : pages,
    });
  }

  return { objects, screens };
}

/** Names of the objects and apps the grants reach, in order, without repeats. */
export function reachedNames({ objects, screens }: Abilities): string[] {
  return [...new Set([...objects.filter((o) => o.can.size > 0).map((o) => o.label), ...screens.map((s) => s.app)])];
}

const appsOf = (screens: ScreenAbility[]) => [...new Set(screens.map((s) => s.app))];

/** The same names without the apps where everything held is out of reach. */
export function openNames({ objects, screens }: Abilities): string[] {
  return reachedNames({ objects, screens: screens.filter((s) => s.access !== 'closed') });
}

/** Apps where they hold something and nothing of it can be used. */
export function closedApps({ screens }: Abilities): string[] {
  const open = new Set(appsOf(screens.filter((s) => s.access !== 'closed')));
  return appsOf(screens).filter((app) => !open.has(app));
}

export const canDoNothing = (abilities: Abilities): boolean => reachedNames(abilities).length === 0;
