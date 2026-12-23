/**
 * What the selectors of a row read from the grants and what each choice writes. A combination a
 * selector cannot express gets its own value, shown as it is until the person picks another one.
 */
import { OBJECT_MATRIX_ACTIONS, type ObjectMatrixRow } from '../../permissions/grantsMatrix';
import type { TabCatalogEntry } from '../../permissions/tabCatalog';
import { grantsToFieldMatrix } from '../../permissions/grantsMatrix';
import type { SetupObjectCatalog } from '../../permissions/objectCatalog';
import { isOn, readsRecords, rowWithPermission, tabAccessOf } from './model';
import { isEntered } from '../../permissions/entrances';
import { appKeys, gatedKeys, SETUP_APP, type AppEntry, type ScreenEntry } from './catalogue';
import { lowerFirst } from '../permission-set-groups/grantPhrase';

export type Entry = 'no' | 'hidden' | 'menu';

export const ENTRY_LABEL: Record<Entry, string> = { menu: 'Sí', hidden: 'Sí, fuera del menú', no: 'No' };

export function entryOf(grants: ReadonlyArray<string>, tab: TabCatalogEntry): Entry {
  const access = tabAccessOf(grants, tab);
  if (!access.available) return 'no';
  return access.visible ? 'menu' : 'hidden';
}

export const entryAccess = (entry: Entry) => ({ available: entry !== 'no', visible: entry === 'menu' });

/** Whether the person gets into a screen: by reading its object, or else by its own tab. */
export function getsInto(grants: ReadonlyArray<string>, screen: ScreenEntry, rows: ReadonlyMap<string, ObjectMatrixRow>): boolean {
  if (!screen.tab) return false;
  if (!screen.readOf) return entryOf(grants, screen.tab) !== 'no';
  const row = rows.get(screen.readOf.resource);
  return !!row && readsRecords(row);
}

export type Records = 'own' | 'view' | 'modify' | 'modify_only';

export const RECORDS_LABEL: Record<Records, string> = {
  own: 'Solo los suyos',
  view: 'Ve los de todos',
  modify: 'Cambia los de todos',
  modify_only: 'Cambia los de todos, sin «Ver los de todos»',
};

export function recordsOf(row: ObjectMatrixRow): Records {
  if (row.canModifyAll) return row.canViewAll ? 'modify' : 'modify_only';
  return row.canViewAll ? 'view' : 'own';
}

/** Why a choice of «Registros» cannot be made yet. */
export function recordsNeeds(row: ObjectMatrixRow, choice: Records): string | undefined {
  if (choice === 'view' && !row.canRead) return 'primero marcá Ver';
  if (choice === 'modify' && !(row.canRead && row.canEdit && row.canDelete)) return 'primero marcá Editar y Eliminar';
  return undefined;
}

export function rowWithRecords(row: ObjectMatrixRow, choice: Records): ObjectMatrixRow {
  if (choice === 'own') return rowWithPermission(row, 'view_all', false).row;
  if (choice === 'view') return rowWithPermission(rowWithPermission(row, 'modify_all', false).row, 'view_all', true).row;
  return rowWithPermission(rowWithPermission(row, 'view_all', true).row, 'modify_all', true).row;
}

/** «Todos», «2 ocultos»: how many fields of an object the person does not see. */
export function fieldsSummary(grants: ReadonlyArray<string>, catalog: SetupObjectCatalog, screen: ScreenEntry, row: ObjectMatrixRow): string {
  if (screen.fields.length === 0) return 'Sin campos';
  const seen = row.canRead ? grantsToFieldMatrix(grants, screen.fields).filter((f) => f.canRead || f.canEdit).length : 0;
  const hidden = screen.fields.length - seen;
  if (hidden === 0) return 'Todos';
  return `${hidden} ${hidden === 1 ? 'oculto' : 'ocultos'}`;
}

/* ------------------------------ one app in the list ------------------------------ */

export type Access = 'Sin acceso' | 'No la abre' | 'Parcial' | 'Completo';

export type AppStats = {
  screens: string;
  data: string;
  actions: string;
  access: Access;
  sensitive: number;
};

const DATA_ACTIONS = OBJECT_MATRIX_ACTIONS.slice(0, 4);

const names = (rows: ReadonlyArray<ObjectMatrixRow>) =>
  rows.length > 2 ? `${rows.length} datos` : rows.map((r) => lowerFirst(r.label)).join(' y ');

function dataPhrase(rows: ReadonlyArray<ObjectMatrixRow>): string {
  if (rows.length === 0) return '—';
  const seen = rows.filter((r) => r.canRead);
  const worked = rows.filter((r) => r.canCreate || r.canEdit || r.canDelete);
  if (seen.length === 0) return worked.length > 0 ? `Trabaja ${names(worked)}` : 'Nada';
  return worked.length > 0 ? `Ve ${names(seen)}, trabaja ${names(worked)}` : `Ve ${names(seen)}`;
}

export function appStats(
  app: AppEntry,
  grants: ReadonlyArray<string>,
  rows: ReadonlyMap<string, ObjectMatrixRow>,
): AppStats {
  const held = new Set(grants);
  const tabs = app.screens.flatMap((s) => s.tab ?? []);
  const data = app.screens.flatMap((s) => (s.object ? (rows.get(s.object.resource) ?? []) : []));
  const open = app.screens.filter((s) => getsInto(grants, s, rows)).length;
  const done = app.actions.filter((a) => held.has(a.key)).length;
  const dataHeld = data.reduce((n, row) => n + DATA_ACTIONS.filter((a) => isOn(row, a)).length, 0);
  const total = tabs.length + data.length * DATA_ACTIONS.length + app.actions.length;
  const all = open + dataHeld + done === total && total > 0;
  return {
    screens: tabs.length > 0 ? `${open} de ${tabs.length}` : '—',
    data: dataPhrase(data),
    actions: app.actions.length > 0 ? `${done} de ${app.actions.length}` : '—',
    access: !appKeys(app).some((k) => held.has(k))
      ? 'Sin acceso'
      : !isEntered(held, app.id) && gatedKeys(app).some((k) => held.has(k))
        ? 'No la abre'
        : all && (app.id === SETUP_APP || isEntered(held, app.id))
          ? 'Completo'
          : 'Parcial',
    sensitive:
      (app.id === SETUP_APP && isEntered(held, app.id) ? 1 : 0) +
      app.actions.filter((a) => a.sensitive && held.has(a.key)).length +
      data.reduce((n, row) => n + [row.canDelete, row.canViewAll, row.canModifyAll].filter(Boolean).length, 0),
  };
}
