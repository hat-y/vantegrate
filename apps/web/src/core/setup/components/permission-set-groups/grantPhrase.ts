/**
 * The phrase of any grant key, for the group exceptions and result. Labels come from the
 * permission-set model (`PERM_PHRASE`); nothing here changes how a choice maps to grant keys.
 */
import type { VantiosActionDto } from '@vantegrate/api-types';
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixAction } from '../../permissions/grantsMatrix';
import { fieldGrantKey } from '../../permissions/fieldCatalog';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import {
  APP_LEVEL_ACTIONS,
  CONSOLE_FEATURE_CATALOG,
  featureGrantKey,
} from '../../permissions/featureCatalog';
import { findObjectTabs, tabGrantKey, type TabCatalogEntry } from '../../permissions/tabCatalog';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/actionGrants';
import { PERM_PHRASE } from '../permission-set-detail/model';

export interface CatalogContext {
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  actions: ReadonlyArray<VantiosActionDto>;
  /** Set only when the server said the organization has no VantiOS, never because a request failed. */
  vantiosAbsent?: boolean;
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

/** A grant key is a technical detail: it is never shown. */
const UNKNOWN = 'Un permiso que esta pantalla no conoce';

const OTHER_GRANTS: Record<string, string> = {
  'setup:manage': 'Administrar Configuración',
  'tool.vantios:execute': 'Usar VantiOS',
  'tool.login-as:execute': 'Ver como otra persona',
  'tool.email-mailbox:execute': 'Casillas de correo',
  'tool.user-photos:execute': 'Cambiar la foto de otras personas',
  'tool.agent-lab:execute': 'Usar el Laboratorio',
  'tool.agent-lab-run:execute': 'Probar modelos en el Laboratorio',
  'tool.agent-lab-settings:execute': 'Cambiar los ajustes del Laboratorio',
  'tool.agent-lab-publish:execute': 'Publicar instrucciones en Arconte',
};

/** The `:available` key of a screen of an object: taking it away changes nothing, reading gets them in. */
export function takesNothing(key: string, ctx: CatalogContext): boolean {
  return [...findObjectTabs(ctx.tabs, ctx.catalog.objects).keys()].some(
    (t) => tabGrantKey(t.appName, t.tabSlug, 'available') === key,
  );
}

/** The phrase of any grant key; a key the catalogs do not know is shown as it is. */
export function grantPhrase(key: string, ctx: CatalogContext): string {
  const [left = '', action = ''] = key.split(':');
  const appAction = APP_LEVEL_ACTIONS.find((a) => a.key === key);
  if (appAction) return appAction.label;
  const appAccess = /^app\.(.+)$/.exec(left);
  if (appAccess && (action === 'visible' || action === 'hidden')) {
    const appName = appAccess[1];
    const label = ctx.tabs.find((t) => t.appName === appName)?.appLabel;
    if (!label) return UNKNOWN;
    return action === 'visible' ? `Abrir la app ${label}` : `Tener cerrada la app ${label}`;
  }
  const tab = /^tab\.([^.]+)\.(.+)$/.exec(left);
  if (tab && (action === 'available' || action === 'visible')) {
    const entry = ctx.tabs.find((t) => tabGrantKey(t.appName, t.tabSlug, action) === key);
    if (entry) {
      const name = `${entry.tabLabel} (${entry.appLabel})`;
      if (action === 'visible') return `Ver ${name} en el menú`;
      return takesNothing(key, ctx) ? `Tener ${name} en el menú (no cambia nada por sí solo)` : `Abrir ${name}`;
    }
    return UNKNOWN;
  }
  if (left.includes('.') && !left.startsWith('tool.')) {
    const field = ctx.catalog.fields.find(
      (f) =>
        fieldGrantKey(f.resource, f.fieldApiName, 'read') === key ||
        fieldGrantKey(f.resource, f.fieldApiName, 'edit') === key,
    );
    if (field) {
      return `${action === 'edit' ? 'Editar' : 'Ver'} el campo ${field.fieldLabel} de ${lower(field.objectLabel)}`;
    }
    return UNKNOWN;
  }
  const object = ctx.catalog.objects.find((o) => o.resource === left);
  if (object && OBJECT_ACTION_SET.has(action)) return objectPhrase(action as ObjectMatrixAction, object.label);
  for (const feature of CONSOLE_FEATURE_CATALOG) {
    const featureAction = feature.actions.find(
      (a) => featureGrantKey(feature.resource, a.action) === key,
    );
    if (featureAction) return `${featureAction.label} en ${feature.label}`;
  }
  const vantios = ctx.actions.find((a) => a.grantKey === key);
  if (vantios) return vantios.label;
  const setting = VANTIOS_SETTING_GRANTS.find((g) => g.grantKey === key);
  if (setting) return `${setting.label} (VantiOS)`;
  return OTHER_GRANTS[key] ?? UNKNOWN;
}
