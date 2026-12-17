/**
 * Pure model of the set editor: one draft of the grants array, edited by every tab.
 *
 * Every function takes the grants and returns new grants. The keys written are the ones the old
 * matrices wrote (`resource:action`, `resource.field:read|edit`, `tab.app.slug:available|visible`,
 * `resource:action` of the console features), so a saved set means the same thing as before.
 */
import type { VantiosActionDto } from '@vantegrate/api-types';
import {
  isFieldLevelGrant,
  isObjectLevelGrant,
  OBJECT_MATRIX_ACTIONS,
  grantsToFieldMatrix,
  grantsToMatrix,
  seedFieldMatrixFromObjectChange,
  seedUncheckedFieldsFromObject,
  type ObjectMatrixAction,
  type ObjectMatrixRow,
} from '../../permissions/grantsMatrix';
import { fieldGrantKey, type FieldPermissionRow } from '../../permissions/fieldCatalog';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import {
  APP_LEVEL_ACTIONS,
  featureGrantKey,
  findFeatureForTabSlug,
  isAppActionGrantKey,
  isConsoleFeatureGrantKey,
} from '../../permissions/featureCatalog';
import {
  grantsToTabMatrix,
  isTabGrantKey,
  tabGrantKey,
  type TabCatalogEntry,
} from '../../permissions/tabCatalog';
import { VANTIOS_SETTING_GRANTS } from '@/core/modules/vantios/setup/VantiosActionGrantsPane';

export type { EditorTab } from '../../permissions/detailPane';
import type { EditorTab } from '../../permissions/detailPane';

export const norm = (grants: ReadonlyArray<string>): string[] => [...new Set(grants)].sort();

export function sameGrants(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  const x = norm(a);
  const y = norm(b);
  return x.length === y.length && x.every((k, i) => k === y[i]);
}

/* ------------------------------ objects ------------------------------ */

export const PERM_LABEL: Record<ObjectMatrixAction, string> = {
  read: 'Ver',
  create: 'Crear',
  edit: 'Editar',
  delete: 'Eliminar',
  view_all: 'Ver los de todos',
  modify_all: 'Modificar los de todos',
};

export const PERM_HINT: Record<ObjectMatrixAction, string> = {
  read: 'Ve sus registros y los de su equipo.',
  create: 'Da de alta registros nuevos.',
  edit: 'Cambia los registros que puede ver.',
  delete: 'Borra registros. No se puede deshacer.',
  view_all: 'Ve los registros de todas las personas, sean de quien sean.',
  modify_all: 'Edita y elimina los registros de todas las personas.',
};

/** Words of the summary: «ver», «eliminar», … */
export const PERM_PHRASE: Record<ObjectMatrixAction, string> = {
  read: 'ver',
  create: 'crear',
  edit: 'editar',
  delete: 'eliminar',
  view_all: 'ver los de todos',
  modify_all: 'modificar los de todos',
};

/** The permissions that can wipe or expose data of other people. */
export const SENSITIVE_PERMS: ReadonlySet<ObjectMatrixAction> = new Set([
  'delete',
  'view_all',
  'modify_all',
]);

/** What each permission needs before it can be turned on. */
export const PERM_DEPENDS: Record<ObjectMatrixAction, ObjectMatrixAction[]> = {
  read: [],
  create: ['read'],
  edit: ['read'],
  delete: ['read'],
  view_all: ['read'],
  modify_all: ['edit', 'delete', 'view_all'],
};

export type AccessLevel = 'none' | 'view' | 'edit' | 'full';

export const LEVELS: ReadonlyArray<{ id: AccessLevel; label: string }> = [
  { id: 'none', label: 'Sin acceso' },
  { id: 'view', label: 'Solo ver' },
  { id: 'edit', label: 'Ver y editar' },
  { id: 'full', label: 'Control total' },
];

export const LEVEL_PERMS: Record<AccessLevel, ObjectMatrixAction[]> = {
  none: [],
  view: ['read'],
  edit: ['read', 'create', 'edit'],
  full: ['read', 'create', 'edit', 'delete', 'view_all', 'modify_all'],
};

const FLAG: Record<ObjectMatrixAction, 'canRead' | 'canCreate' | 'canEdit' | 'canDelete' | 'canViewAll' | 'canModifyAll'> = {
  read: 'canRead',
  create: 'canCreate',
  edit: 'canEdit',
  delete: 'canDelete',
  view_all: 'canViewAll',
  modify_all: 'canModifyAll',
};

export const isOn = (row: ObjectMatrixRow, action: ObjectMatrixAction): boolean => row[FLAG[action]];

export function onPerms(row: ObjectMatrixRow): ObjectMatrixAction[] {
  return OBJECT_MATRIX_ACTIONS.filter((a) => isOn(row, a));
}

export function levelOfRow(row: ObjectMatrixRow): AccessLevel | 'custom' {
  const on = new Set(onPerms(row));
  for (const level of LEVELS) {
    const want = LEVEL_PERMS[level.id];
    if (on.size === want.length && want.every((a) => on.has(a))) return level.id;
  }
  return 'custom';
}

export function levelLabel(level: AccessLevel | 'custom'): string {
  return level === 'custom' ? 'Personalizado' : (LEVELS.find((l) => l.id === level)?.label ?? level);
}

function withFlag(row: ObjectMatrixRow, action: ObjectMatrixAction, value: boolean): ObjectMatrixRow {
  return { ...row, [FLAG[action]]: value };
}

export function rowWithLevel(row: ObjectMatrixRow, level: AccessLevel): ObjectMatrixRow {
  const want = new Set(LEVEL_PERMS[level]);
  let next = row;
  for (const action of OBJECT_MATRIX_ACTIONS) next = withFlag(next, action, want.has(action));
  return next;
}

/** The permissions still off that `action` needs. */
export function missingDependencies(row: ObjectMatrixRow, action: ObjectMatrixAction): ObjectMatrixAction[] {
  return PERM_DEPENDS[action].filter((d) => !isOn(row, d));
}

/**
 * Turns one permission on or off. Turning on changes only that permission (the screen blocks it
 * until its dependencies are on). Turning off also turns off what depended on it; `removed` lists
 * those so the screen can say so.
 */
export function rowWithPermission(
  row: ObjectMatrixRow,
  action: ObjectMatrixAction,
  on: boolean,
): { row: ObjectMatrixRow; removed: ObjectMatrixAction[] } {
  if (on) return { row: withFlag(row, action, true), removed: [] };
  let next = withFlag(row, action, false);
  const removed: ObjectMatrixAction[] = [];
  const queue: ObjectMatrixAction[] = [action];
  while (queue.length > 0) {
    const gone = queue.shift()!;
    for (const other of OBJECT_MATRIX_ACTIONS) {
      if (PERM_DEPENDS[other].includes(gone) && isOn(next, other)) {
        next = withFlag(next, other, false);
        removed.push(other);
        queue.push(other);
      }
    }
  }
  return { row: next, removed };
}

/* ------------------------------ fields ------------------------------ */

export type FieldLevel = 'hidden' | 'view' | 'edit';

export const FIELD_LEVELS: ReadonlyArray<{ id: FieldLevel; label: string }> = [
  { id: 'hidden', label: 'Oculto' },
  { id: 'view', label: 'Ver' },
  { id: 'edit', label: 'Editar' },
];

export function fieldLevelOf(row: Pick<FieldPermissionRow, 'canRead' | 'canEdit'>): FieldLevel {
  if (row.canEdit) return 'edit';
  return row.canRead ? 'view' : 'hidden';
}

function fieldFlags(level: FieldLevel): { canRead: boolean; canEdit: boolean } {
  return { canRead: level !== 'hidden', canEdit: level === 'edit' };
}

function writeFields(
  grants: ReadonlyArray<string>,
  rows: ReadonlyArray<FieldPermissionRow>,
): string[] {
  const owned = new Set<string>();
  for (const r of rows) {
    owned.add(fieldGrantKey(r.resource, r.fieldApiName, 'read'));
    owned.add(fieldGrantKey(r.resource, r.fieldApiName, 'edit'));
  }
  const next = grants.filter((k) => !owned.has(k));
  for (const r of rows) {
    if (r.canRead) next.push(fieldGrantKey(r.resource, r.fieldApiName, 'read'));
    if (r.canEdit) next.push(fieldGrantKey(r.resource, r.fieldApiName, 'edit'));
  }
  return norm(next);
}

function fieldRowsOf(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
): FieldPermissionRow[] {
  return grantsToFieldMatrix(
    grants,
    catalog.fields.filter((f) => f.resource === resource),
  );
}

export function applyFieldLevel(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
  fieldApiName: string,
  level: FieldLevel,
): string[] {
  return applyFieldLevelToAll(grants, catalog, resource, level, [fieldApiName]);
}

/** One level for every field of the object (or for `only`), except the `locked` ones. */
export function applyFieldLevelToAll(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
  level: FieldLevel,
  only?: ReadonlyArray<string>,
  locked: ReadonlyArray<string> = [],
): string[] {
  const rows = fieldRowsOf(grants, catalog, resource).map((r) =>
    (only && !only.includes(r.fieldApiName)) || locked.includes(r.fieldApiName)
      ? r
      : { ...r, ...fieldFlags(level) },
  );
  return writeFields(grants, rows);
}

export function objectRowOf(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
): ObjectMatrixRow | undefined {
  return grantsToMatrix(grants, catalog.objects).find((r) => r.resource === resource);
}

/**
 * Writes the six permissions of one object and moves its fields along the way the old matrix did
 * (Leer on opens the fields to Ver, Crear/Editar on to Editar, off closes them). Turning Editar
 * off moves fields left in Editar down to Ver; `fieldsDowngraded` counts them.
 */
export function applyObjectRow(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
  next: ObjectMatrixRow,
): { grants: string[]; fieldsChanged: number; fieldsDowngraded: number } {
  const previous = objectRowOf(grants, catalog, resource) ?? next;
  const owned = new Set([...OBJECT_MATRIX_ACTIONS, 'write'].map((a) => `${resource}:${a}`));
  const kept = grants.filter((k) => !owned.has(k));
  for (const action of OBJECT_MATRIX_ACTIONS) {
    if (isOn(next, action)) kept.push(`${resource}:${action}`);
  }

  const before = fieldRowsOf(grants, catalog, resource);
  const seeded = seedFieldMatrixFromObjectChange(before, resource, previous, next);
  // Only turning Editar off lowers fields from Editar to Ver; other changes leave them alone.
  const editTurnedOff = previous.canEdit && !next.canEdit;
  const after = seeded.map((f) => (editTurnedOff ? { ...f, canEdit: false } : f));
  const fieldsChanged = after.filter(
    (f, i) => f.canRead !== before[i].canRead || f.canEdit !== before[i].canEdit,
  ).length;
  const fieldsDowngraded = after.filter(
    (f, i) => before[i].canEdit && !f.canEdit && f.canRead,
  ).length;
  return { grants: writeFields(kept, after), fieldsChanged, fieldsDowngraded };
}

/**
 * Before a save: an object that is open but whose fields were never set is saved with its fields
 * open, so closing one later actually takes effect (the old behaviour of the object save).
 */
export function withSeededFields(
  grants: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
): string[] {
  const objects = grantsToMatrix(grants, catalog.objects);
  const fields = grantsToFieldMatrix(grants, catalog.fields);
  return writeFields(grants, seedUncheckedFieldsFromObject(fields, objects));
}

/* ------------------------------- tabs ------------------------------- */

export function setTabAccess(
  grants: ReadonlyArray<string>,
  entry: Pick<TabCatalogEntry, 'appName' | 'tabSlug'>,
  access: { available: boolean; visible: boolean },
): string[] {
  const available = tabGrantKey(entry.appName, entry.tabSlug, 'available');
  const visible = tabGrantKey(entry.appName, entry.tabSlug, 'visible');
  const next = grants.filter((k) => k !== available && k !== visible);
  if (access.available) next.push(available);
  if (access.available && access.visible) next.push(visible);
  return norm(next);
}

export function tabAccessOf(
  grants: ReadonlyArray<string>,
  entry: TabCatalogEntry,
): { available: boolean; visible: boolean } {
  const [row] = grantsToTabMatrix(grants, [entry]);
  return { available: row.available, visible: row.visible };
}

/* ------------------------- features and grants ------------------------- */

export function toggleGrant(grants: ReadonlyArray<string>, key: string, on: boolean): string[] {
  const rest = grants.filter((k) => k !== key);
  return norm(on ? [...rest, key] : rest);
}

export function setFeatureAction(
  grants: ReadonlyArray<string>,
  resource: string,
  action: string,
  on: boolean,
): string[] {
  return toggleGrant(grants, featureGrantKey(resource, action), on);
}

export function setGrantsOn(grants: ReadonlyArray<string>, keys: ReadonlyArray<string>, on: boolean): string[] {
  const set = new Set(keys);
  const rest = grants.filter((k) => !set.has(k));
  return norm(on ? [...rest, ...keys] : rest);
}

/** What each console action does, for the switch rows (the grant label alone says too little). */
export const FEATURE_ACTION_HINT: Record<string, Record<string, string>> = {
  chat: {
    read: 'Abre la consola y lee las conversaciones de los clientes.',
    send: 'Responde a los clientes por WhatsApp e Instagram.',
    take_control: 'Frena al asistente del chat y sigue la conversación a mano.',
    return_control: 'Le devuelve la conversación al asistente del chat.',
    transfer: 'Asigna o deriva una conversación a otra persona.',
    close: 'Cierra conversaciones resueltas y vuelve a abrirlas.',
    dismiss: 'Descarta avisos de conversaciones que pedían una persona.',
  },
  process: {
    read: 'Consulta las facturas que lee Arconte.',
    run: 'Sube y procesa facturas.',
  },
  assistant_runtime: {
    read: 'Consulta cómo está configurado el asistente.',
  },
};

/* ------------------------------- dirty ------------------------------- */

function isAppsGrant(key: string): boolean {
  return (
    isTabGrantKey(key) || isConsoleFeatureGrantKey(key) || isAppActionGrantKey(key) || key.startsWith('tool.')
  );
}

function isDataGrant(key: string, catalog: SetupObjectCatalog): boolean {
  if (isAppsGrant(key)) return false;
  return isFieldLevelGrant(key) || isObjectLevelGrant(key, catalog.objects);
}

/** The tabs that hold changes: the grants of «Datos» and of «Apps y acciones» that differ. */
export function dirtyTabsOf(
  base: ReadonlyArray<string>,
  draft: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
): EditorTab[] {
  const out: EditorTab[] = [];
  const part = (grants: ReadonlyArray<string>, pick: (k: string) => boolean) =>
    grants.filter(pick);
  if (!sameGrants(part(base, (k) => isDataGrant(k, catalog)), part(draft, (k) => isDataGrant(k, catalog)))) {
    out.push('datos');
  }
  if (!sameGrants(part(base, isAppsGrant), part(draft, isAppsGrant))) out.push('apps');
  return out;
}

export function objectIsDirty(
  base: ReadonlyArray<string>,
  draft: ReadonlyArray<string>,
  catalog: SetupObjectCatalog,
  resource: string,
): boolean {
  const mine = (k: string) =>
    k.startsWith(`${resource}:`) || k.startsWith(`${resource}.`);
  return !sameGrants(
    base.filter((k) => !isAppsGrant(k) && mine(k)),
    draft.filter((k) => !isAppsGrant(k) && mine(k)),
  );
}

/* ------------------------------ summary ------------------------------ */

export type SummaryPart = { text: string; sensitive: boolean };
export type SummaryLine = { title: string; parts: SummaryPart[]; text: string };
export type Summary = { can: SummaryLine[]; cannot: SummaryLine[]; sensitive: string[] };

function line(title: string, parts: SummaryPart[]): SummaryLine {
  return { title, parts, text: `${title} · ${parts.map((p) => p.text).join(', ')}.` };
}

/** «Qué puede hacer», generated from the grants: it is never typed by hand. */
export function buildSummary(input: {
  grants: ReadonlyArray<string>;
  catalog: SetupObjectCatalog;
  tabs: ReadonlyArray<TabCatalogEntry>;
  actions: ReadonlyArray<VantiosActionDto>;
}): Summary {
  const { grants, catalog, tabs, actions } = input;
  const held = new Set(grants);
  const can: SummaryLine[] = [];
  const cannot: SummaryLine[] = [];
  const sensitive: string[] = [];

  for (const row of grantsToMatrix(grants, catalog.objects)) {
    const on = onPerms(row);
    const off = OBJECT_MATRIX_ACTIONS.filter((a) => !on.includes(a));
    if (on.length > 0) {
      can.push(
        line(
          row.label,
          on.map((a) => ({ text: PERM_PHRASE[a], sensitive: SENSITIVE_PERMS.has(a) })),
        ),
      );
      for (const a of on) {
        if (SENSITIVE_PERMS.has(a)) sensitive.push(`${PERM_PHRASE[a]} (${row.label.toLowerCase()})`);
      }
    }
    if (on.length === 0) {
      cannot.push({ title: row.label, parts: [], text: `Sin acceso a ${row.label}.` });
    } else if (off.length > 0) {
      cannot.push({
        title: row.label,
        parts: off.map((a) => ({ text: PERM_PHRASE[a], sensitive: false })),
        text: `${row.label} · no puede ${off.map((a) => PERM_PHRASE[a]).join(', ')}.`,
      });
    }
  }

  const tabRows = grantsToTabMatrix(grants, tabs);
  const availableFeatureIds = new Set<string>();
  for (const row of tabRows) {
    if (!row.available) continue;
    const f = findFeatureForTabSlug(row.tabSlug);
    if (f) availableFeatureIds.add(f.id);
  }
  const reportedFeatureIds = new Set<string>();

  for (const row of tabRows) {
    const feature = findFeatureForTabSlug(row.tabSlug);
    const featureDoing = feature
      ? feature.actions.filter((a) => held.has(featureGrantKey(feature.resource, a.action)))
      : [];
    const showDoingHere = Boolean(
      feature &&
        featureDoing.length > 0 &&
        (row.available ||
          (!availableFeatureIds.has(feature.id) && !reportedFeatureIds.has(feature.id))),
    );
    if (showDoingHere && feature) reportedFeatureIds.add(feature.id);
    if (!row.available && !showDoingHere) continue;
    const parts: SummaryPart[] = [];
    if (row.available) parts.push({ text: 'puede abrirla', sensitive: false });
    if (row.visible) parts.push({ text: 'la ve en su menú', sensitive: false });
    if (showDoingHere) {
      for (const a of featureDoing) parts.push({ text: a.label.toLowerCase(), sensitive: false });
    }
    can.push(line(`${row.appLabel} · ${row.tabLabel}`, parts));
  }

  // App-level actions (Arconte's documents): one line per app, after its tabs.
  const appNames = [...new Set(tabs.map((t) => t.appName))];
  for (const appName of appNames) {
    const doing = APP_LEVEL_ACTIONS.filter((a) => a.appName === appName && held.has(a.key));
    if (doing.length === 0) continue;
    const appLabel = tabs.find((t) => t.appName === appName)!.appLabel;
    can.push(line(appLabel, doing.map((a) => ({ text: a.label.toLowerCase(), sensitive: a.sensitive }))));
    for (const a of doing) if (a.sensitive) sensitive.push(`${a.label.toLowerCase()} (${appLabel})`);
  }

  const vantios = actions.filter((a) => held.has(a.grantKey));
  const models = VANTIOS_SETTING_GRANTS.filter((g) => held.has(g.grantKey));
  if (vantios.length > 0 || models.length > 0) {
    can.push(
      line('VantiOS', [
        ...models.map((g) => ({ text: g.label.replace('VantiOS · ', '').toLowerCase(), sensitive: false })),
        ...vantios.map((a) => ({ text: a.label.toLowerCase(), sensitive: !a.reversible })),
      ]),
    );
    for (const a of vantios) if (!a.reversible) sensitive.push(`${a.label.toLowerCase()} (VantiOS)`);
  }

  return { can, cannot, sensitive };
}
