/**
 * The catalogue as the «Permisos» tab shows it: one entry per app with its screens, data and actions.
 * Read only: every change goes through the functions of `model.ts`. A screen or a data object listed
 * in two apps points at the same grants.
 */
import type { VantiosActionDto } from '@vantegrate/api-types';
import { objectHasRecordPage } from '@/core/lib/registry/recordPages';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/actionGrants';
import {
  appActionsOf,
  featureGrantKey,
  findFeatureForTabSlug,
  type AppActionDef,
} from '../../permissions/featureCatalog';
import { ARCONTE_RESOURCE } from '../../permissions/arconteFields';
import { fieldGrantKey } from '../../permissions/fieldCatalog';
import { OBJECT_MATRIX_ACTIONS } from '../../permissions/grantsMatrix';
import type { FieldCatalogEntry, ObjectCatalogEntry, SetupObjectCatalog } from '../../permissions/objectCatalog';
import { findObjectTabs, findTabsForResource, tabGrantKey, type TabCatalogEntry } from '../../permissions/tabCatalog';
import type { DetailPane } from '../../permissions/detailPane';
import { CONFIG_PAGE_GRANTS, entranceKeys } from '../../permissions/entrances';
import { FEATURE_ACTION_HINT } from './model';

export const VANTIOS_APP = 'vantios';
/** Where the grants that belong to no app are listed. */
export const SETUP_APP = 'setup';
const NO_APP_GRANT = 'tool.external-credentials:execute';

/** Grants of Configuración that belong to no app and to no page of their own. */
export const SETUP_ACTIONS: ActionEntry[] = [
  {
    key: 'tool.email-mailbox:execute',
    label: 'Casillas de correo',
    hint: 'Crear, cambiar y borrar las casillas que reciben documentos, y ver los mails que llegan (quién escribe y el asunto). Además hace falta «Administrar Configuración».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.login-as:execute',
    label: 'Ver como otra persona',
    hint: 'Actuar como otra persona, con sus permisos: lo que hagás es de verdad y queda registrado. Además hace falta «Administrar Configuración».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.user-photos:execute',
    label: 'Cambiar la foto de otras personas',
    hint: 'Poner, reemplazar y quitar la foto de otra persona. La propia la cambia cada uno. Además hace falta «Administrar Configuración».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.agent-lab:execute',
    label: 'Usar el Laboratorio',
    hint: 'Entrar al Laboratorio, manejar los casos y ver los resultados. Es para la gente de Vantegrate. Además hace falta «Administrar Configuración».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.agent-lab-run:execute',
    label: 'Probar modelos en el Laboratorio',
    hint: 'Leer documentos y lanzar pruebas con modelos: gasta. Además hace falta «Usar el Laboratorio».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.agent-lab-settings:execute',
    label: 'Cambiar los ajustes del Laboratorio',
    hint: 'Cambiar los topes y la clave que paga. Además hace falta «Usar el Laboratorio».',
    group: 'Organización',
    sensitive: true,
  },
  {
    key: 'tool.agent-lab-publish:execute',
    label: 'Publicar instrucciones en Arconte',
    hint: 'Cambiar las instrucciones con las que Arconte lee en la empresa, y volver atrás. Además hace falta «Usar el Laboratorio».',
    group: 'Organización',
    sensitive: true,
  },
];

export type ScreenEntry = {
  id: string;
  label: string;
  /** Missing on data that has no screen of its own. */
  tab?: TabCatalogEntry;
  object?: ObjectCatalogEntry;
  /** Set on a screen of an object: reading it gets the person in, the tab only decides the menu. */
  readOf?: ObjectCatalogEntry;
  fields: FieldCatalogEntry[];
};

export type ActionEntry = {
  key: string;
  label: string;
  hint: string;
  group: string;
  sensitive: boolean;
  /** Set on an action of the app itself: it can depend on others. */
  appAction?: AppActionDef;
  /** Set on an action of a screen: without the screen it cannot be used. */
  feature?: string;
};

export type AppEntry = { id: string; label: string; screens: ScreenEntry[]; actions: ActionEntry[] };

export type CatalogueInput = {
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  /** `undefined` where the organization does not have VantiOS. */
  vantios: ReadonlyArray<VantiosActionDto> | undefined;
};

const VANTIOS_GROUPS: Record<string, string> = {
  arconte: 'Acciones en Arconte',
  console: 'Acciones en la consola',
  records: 'Acciones en registros',
  orders: 'Acciones en pedidos',
  sellium: 'Acciones en Sellium',
  users: 'Acciones en usuarios',
};

const settingAction = (grant: (typeof VANTIOS_SETTING_GRANTS)[number], label = grant.label): ActionEntry => ({
  key: grant.grantKey,
  label,
  hint: grant.description,
  group: /-read:execute$/.test(grant.grantKey) ? 'Qué puede consultar' : 'Funciones',
  sensitive: false,
});

function tabActions(tabs: ReadonlyArray<TabCatalogEntry>): ActionEntry[] {
  const out: ActionEntry[] = [];
  for (const tab of tabs) {
    const feature = findFeatureForTabSlug(tab.tabSlug);
    for (const a of feature?.actions ?? []) {
      const key = featureGrantKey(feature!.resource, a.action);
      if (out.some((o) => o.key === key)) continue;
      out.push({
        key,
        label: a.label,
        hint: FEATURE_ACTION_HINT[feature!.resource]?.[a.action] ?? '',
        group: tab.tabLabel,
        sensitive: false,
        feature: feature!.id,
      });
    }
  }
  return out;
}

export function buildApps({ catalog, tabs, vantios }: CatalogueInput): AppEntry[] {
  const fieldsOf = (resource: string) => catalog.fields.filter((f) => f.resource === resource);
  const placed = new Set<string>();
  const objectTabs = findObjectTabs(tabs, catalog.objects);
  const apps: AppEntry[] = [];
  for (const id of [...new Set(tabs.map((t) => t.appName))]) {
    const own = tabs.filter((t) => t.appName === id);
    const objectOfTab = new Map<string, ObjectCatalogEntry>();
    for (const object of catalog.objects) {
      const [tab] = findTabsForResource(own, object.resource, object.apiName);
      if (tab && !objectOfTab.has(tab.tabId)) {
        objectOfTab.set(tab.tabId, object);
        placed.add(object.resource);
      }
    }
    apps.push({
      id,
      label: own[0]!.appLabel,
      screens: own.map((tab) => {
        const object = objectOfTab.get(tab.tabId);
        return { id: tab.tabId, label: tab.tabLabel, tab, object, readOf: objectTabs.get(tab), fields: object ? fieldsOf(object.resource) : [] };
      }),
      actions: [
        ...tabActions(own),
        ...appActionsOf(id).map((a) => ({
          key: a.key,
          label: a.label,
          hint: a.hint,
          group: own[0]!.appLabel,
          sensitive: a.sensitive,
          appAction: a,
        })),
      ],
    });
  }

  if (vantios) {
    let app = apps.find((a) => a.id === VANTIOS_APP);
    if (!app) apps.push((app = { id: VANTIOS_APP, label: 'VantiOS', screens: [], actions: [] }));
    app.actions.push(
      ...VANTIOS_SETTING_GRANTS.filter((g) => g.grantKey !== NO_APP_GRANT).map((g) => settingAction(g)),
      ...vantios.map((a) => ({
        key: a.grantKey,
        label: a.label,
        hint: a.reversible ? a.description : `${a.description} No se puede deshacer.`,
        group: VANTIOS_GROUPS[a.app] ?? 'Acciones',
        sensitive: !a.reversible,
      })),
    );
  }

  const dataOnly = (object: ObjectCatalogEntry): ScreenEntry => ({
    id: `data-${object.resource}`,
    label: object.label,
    object,
    fields: fieldsOf(object.resource),
  });
  const orphans: ScreenEntry[] = [];
  for (const object of catalog.objects) {
    if (placed.has(object.resource)) continue;
    const arconte = object.resource === ARCONTE_RESOURCE ? apps.find((a) => a.id === 'arconte') : undefined;
    if (arconte) arconte.screens.push(dataOnly(object));
    else orphans.push(dataOnly(object));
  }
  const noApp = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === NO_APP_GRANT)!;
  apps.push({ id: SETUP_APP, label: 'Configuración', screens: orphans, actions: [{ ...settingAction(noApp), group: 'Organización' }, ...SETUP_ACTIONS] });
  return apps;
}

/* ------------------------------ grants of an app ------------------------------ */

const screenKeys = (screen: ScreenEntry): string[] => [
  ...(screen.tab
    ? (['available', 'visible'] as const).map((a) => tabGrantKey(screen.tab!.appName, screen.tab!.tabSlug, a))
    : []),
  ...(screen.object
    ? [
        ...[...OBJECT_MATRIX_ACTIONS, 'write'].map((a) => `${screen.object!.resource}:${a}`),
        ...screen.fields.flatMap((f) => [
          fieldGrantKey(f.resource, f.fieldApiName, 'read'),
          fieldGrantKey(f.resource, f.fieldApiName, 'edit'),
        ]),
      ]
    : []),
];

export const appKeys = (app: AppEntry): string[] => [
  ...entranceKeys(app.id),
  ...app.screens.flatMap(screenKeys),
  ...app.actions.map((a) => a.key),
];

/**
 * The grants of an app that are useless until it is opened. The menu keys of an object screen are not
 * among them, nor is its data when the object has a record page: those records open by link, app or no
 * app. In Configuración neither is the data with no screen: reading records does not ask for
 * `setup:manage`.
 */
export function gatedKeys(app: AppEntry): string[] {
  if (app.id === SETUP_APP) return app.actions.map((a) => a.key);
  const free = new Set(
    app.screens.flatMap((s) => {
      if (!s.readOf) return [];
      if (objectHasRecordPage(s.readOf.apiName ?? '')) return screenKeys(s);
      return screenKeys({ ...s, object: undefined });
    }),
  );
  return appKeys(app).filter((k) => !CONFIG_PAGE_GRANTS.has(k) && !free.has(k));
}

/** The app a saved or deep-linked place points at, or `null` for the list of apps. */
export function appOfPane(pane: DetailPane, apps: ReadonlyArray<AppEntry>): AppEntry | null {
  const find = (test: (app: AppEntry) => boolean) => apps.find(test) ?? null;
  switch (pane.id) {
    case 'apps':
      return find((a) => a.id === pane.app);
    case 'vantios':
      return find((a) => a.id === VANTIOS_APP);
    case 'tab':
      return find((a) => a.screens.some((s) => s.tab?.tabId === pane.tabId));
    case 'object':
      return find((a) => a.screens.some((s) => s.object?.resource === pane.resource));
    default:
      return null;
  }
}

/* ------------------------------ search ------------------------------ */

export const matches = (query: string, ...parts: string[]): boolean =>
  parts.join(' ').toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es'));

/** The names inside an app that match, for «where did you find it». */
export function foundInside(app: AppEntry, query: string): string[] {
  const names = [
    ...app.screens.flatMap((s) => [
      ...(matches(query, s.label, s.object?.label ?? '') ? [s.label] : []),
      ...s.fields.filter((f) => matches(query, f.fieldLabel)).map((f) => `${f.fieldLabel} (${s.label})`),
    ]),
    ...app.actions.filter((a) => matches(query, a.label, a.hint)).map((a) => a.label),
  ];
  return [...new Set(names)];
}
