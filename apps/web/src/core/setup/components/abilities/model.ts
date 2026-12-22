import type { VantiosActionDto } from '@vantegrate/api-types';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import {
  APP_LEVEL_ACTIONS,
  featureGrantKey,
  findFeatureForTabSlug,
} from '../../permissions/featureCatalog';
import { grantsToMatrix, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { grantsToTabMatrix, type TabCatalogEntry } from '../../permissions/tabCatalog';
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

/**
 * What a list of grants really lets someone do, ready to show: every object of the catalogue, and only
 * the screens and actions they have. A set, a group and a person all go through here.
 */
export function buildAbilities(input: {
  grants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  actions: ReadonlyArray<VantiosActionDto>;
}): Abilities {
  const { grants, catalog, tabs, actions } = input;
  const held = new Set(grants);

  const objects = grantsToMatrix(grants, catalog.objects).map(
    (row): ObjectAbility => ({
      resource: row.resource,
      label: row.label,
      level: levelLabel(levelOfRow(row)),
      can: new Set(onPerms(row)),
    }),
  );

  const tabRows = grantsToTabMatrix(grants, tabs);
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
      if (!row.available && !here) continue;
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
        access: null,
        actions: own.map((a) => ({ label: a.label, sensitive: a.sensitive })),
      });
    }
  }

  const vantios: ScreenAction[] = [
    ...VANTIOS_SETTING_GRANTS.filter((g) => held.has(g.grantKey)).map((g) => ({ label: g.label, sensitive: false })),
    ...actions
      .filter((a) => held.has(a.grantKey))
      .map((a) => ({ label: a.label, sensitive: !a.reversible })),
  ];
  if (vantios.length > 0) {
    screens.push({ id: 'vantios/*', app: 'VantiOS', name: APP_WIDE, access: null, actions: vantios });
  }

  return { objects, screens };
}

/** Names of the objects and apps the grants reach, in order, without repeats. */
export function reachedNames({ objects, screens }: Abilities): string[] {
  return [...new Set([...objects.filter((o) => o.can.size > 0).map((o) => o.label), ...screens.map((s) => s.app)])];
}

export const canDoNothing = (abilities: Abilities): boolean => reachedNames(abilities).length === 0;
