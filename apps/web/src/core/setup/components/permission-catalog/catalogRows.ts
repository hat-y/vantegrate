/**
 * Pure model of «Catálogo de permisos»: every permission the Setup can grant, written as a phrase
 * and grouped by app and object, plus the phrase of any grant key (for the group exceptions).
 * Labels come from the permission-set model (`PERM_PHRASE`, `SENSITIVE_PERMS`); nothing here changes
 * how a choice maps to grant keys.
 */
import type { VantiosActionDto } from '@vantegrate/api-types';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import { fieldGrantKey } from '../../permissions/fieldCatalog';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { APP_LEVEL_ACTIONS, CONSOLE_FEATURE_CATALOG, featureGrantKey } from '../../permissions/featureCatalog';
import { tabGrantKey, type TabCatalogEntry } from '../../permissions/tabCatalog';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';
import { PERM_PHRASE, SENSITIVE_PERMS } from '../permission-set-detail/model';

export interface CatalogContext {
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  actions: ReadonlyArray<VantiosActionDto>;
}

export interface CatalogRow {
  /** The grant key that holds the permission (`visible` rows also count `available`, see `holds`). */
  key: string;
  phrase: string;
  sensitive: boolean;
  app: string;
  object: string;
  /** True when a grant list gives this permission. */
  holds: (grants: ReadonlySet<string>) => boolean;
}

export interface CatalogGroup {
  app: string;
  object: string;
  rows: CatalogRow[];
}

const lower = (s: string) => s.toLowerCase();
const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
export const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);

/** «Eliminar pedidos», «Ver los pedidos de todos»: the phrase of one object permission. */
function objectPhrase(action: ObjectMatrixAction, objectLabel: string): string {
  const o = lower(objectLabel);
  if (action === 'view_all') return `Ver ${o} de todos`;
  if (action === 'modify_all') return `Modificar ${o} de todos`;
  return upperFirst(`${PERM_PHRASE[action]} ${o}`);
}

const OBJECT_ACTION_SET: ReadonlySet<string> = new Set(OBJECT_MATRIX_ACTIONS);

/** The phrase of any grant key; a key the catalogs do not know is shown as it is. */
export function grantPhrase(key: string, ctx: CatalogContext): string {
  const [left = '', action = ''] = key.split(':');
  const appAction = APP_LEVEL_ACTIONS.find((a) => a.key === key);
  if (appAction) return appAction.label;
  const tab = /^tab\.([^.]+)\.(.+)$/.exec(left);
  if (tab && (action === 'available' || action === 'visible')) {
    const entry = ctx.tabs.find((t) => tabGrantKey(t.appName, t.tabSlug, action) === key);
    if (entry) {
      return action === 'available'
        ? `Abrir ${entry.tabLabel} (${entry.appLabel})`
        : `Ver ${entry.tabLabel} (${entry.appLabel}) en el menú`;
    }
    return key;
  }
  if (left.includes('.')) {
    const field = ctx.catalog.fields.find(
      (f) =>
        fieldGrantKey(f.resource, f.fieldApiName, 'read') === key ||
        fieldGrantKey(f.resource, f.fieldApiName, 'edit') === key,
    );
    if (field) {
      return `${action === 'edit' ? 'Editar' : 'Ver'} el campo ${field.fieldLabel} de ${lower(field.objectLabel)}`;
    }
    return key;
  }
  const object = ctx.catalog.objects.find((o) => o.resource === left);
  if (object && OBJECT_ACTION_SET.has(action)) return objectPhrase(action as ObjectMatrixAction, object.label);
  const feature = CONSOLE_FEATURE_CATALOG.find((f) => f.resource === left);
  const featureAction = feature?.actions.find((a) => a.action === action);
  if (feature && featureAction) return `${featureAction.label} en ${feature.label}`;
  const vantios = ctx.actions.find((a) => a.grantKey === key);
  if (vantios) return vantios.label;
  const setting = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === key);
  if (setting) return setting.label;
  return key;
}

/** Every permission, grouped by app and object, in a stable order (apps A–Z, «Datos» first). */
export function buildCatalogGroups(ctx: CatalogContext): CatalogGroup[] {
  const groups = new Map<string, CatalogGroup>();
  const add = (app: string, object: string, row: Omit<CatalogRow, 'app' | 'object'>) => {
    const id = `${app}\u0000${object}`;
    let g = groups.get(id);
    if (!g) {
      g = { app, object, rows: [] };
      groups.set(id, g);
    }
    g.rows.push({ ...row, app, object });
  };

  for (const o of ctx.catalog.objects) {
    for (const action of OBJECT_MATRIX_ACTIONS) {
      const key = `${o.resource}:${action}`;
      add('Datos', o.label, {
        key,
        phrase: objectPhrase(action, o.label),
        sensitive: SENSITIVE_PERMS.has(action),
        holds: (g) =>
          g.has(key) || ((action === 'create' || action === 'edit') && g.has(`${o.resource}:write`)),
      });
    }
  }

  for (const t of ctx.tabs) {
    const available = tabGrantKey(t.appName, t.tabSlug, 'available');
    const visible = tabGrantKey(t.appName, t.tabSlug, 'visible');
    add(t.appLabel, t.tabLabel, {
      key: available,
      phrase: grantPhrase(available, ctx),
      sensitive: false,
      holds: (g) => g.has(available) || g.has(visible),
    });
    add(t.appLabel, t.tabLabel, {
      key: visible,
      phrase: grantPhrase(visible, ctx),
      sensitive: false,
      holds: (g) => g.has(visible),
    });
  }

  for (const f of CONSOLE_FEATURE_CATALOG) {
    const [app = f.label, ...rest] = f.label.split(' · ');
    const object = rest.join(' · ') || f.label;
    for (const a of f.actions) {
      const key = featureGrantKey(f.resource, a.action);
      add(app, object, { key, phrase: grantPhrase(key, ctx), sensitive: false, holds: (g) => g.has(key) });
    }
  }

  // App-level actions (Arconte's documents): listed where the organization has that app's tabs.
  const appsWithTabs = new Set(ctx.tabs.map((t) => t.appName));
  for (const a of APP_LEVEL_ACTIONS) {
    if (!appsWithTabs.has(a.appName)) continue;
    const appLabel = ctx.tabs.find((t) => t.appName === a.appName)!.appLabel;
    add(appLabel, 'Documentos y facturas', {
      key: a.key,
      phrase: a.label,
      sensitive: a.sensitive,
      holds: (g) => g.has(a.key),
    });
  }

  // As in the set editor, VantiOS is listed only where the organization has it (its actions load).
  for (const g of ctx.actions.length > 0 ? VANTIOS_SETTING_GRANTS : []) {
    add('VantiOS', 'Modelos', {
      key: g.grantKey,
      phrase: g.label,
      sensitive: false,
      holds: (held) => held.has(g.grantKey),
    });
  }
  for (const a of ctx.actions) {
    add('VantiOS', 'Acciones', {
      key: a.grantKey,
      phrase: a.label,
      sensitive: !a.reversible,
      holds: (held) => held.has(a.grantKey),
    });
  }

  return [...groups.values()].sort((x, y) => {
    if (x.app !== y.app) {
      if (x.app === 'Datos') return -1;
      if (y.app === 'Datos') return 1;
      return x.app.localeCompare(y.app, 'es');
    }
    return x.object.localeCompare(y.object, 'es');
  });
}

/** True when the sets do not all agree on the permission (some give it, some do not). */
export function differs(row: CatalogRow, setGrants: ReadonlyArray<ReadonlySet<string>>): boolean {
  const flags = setGrants.map((g) => row.holds(g));
  return flags.some(Boolean) && !flags.every(Boolean);
}
