import {
  FALLBACK_OBJECT_CATALOG,
  type FieldCatalogEntry,
  type ObjectCatalogEntry,
} from './objectCatalog';
import { fieldGrantKey, type FieldPermissionRow } from './fieldCatalog';
import { isAppAccessGrantKey } from './appAccess';
import { isTabGrantKey } from './tabCatalog';
import type { ObjectCapabilityRow } from './types';

/**
 * Matrix row: the typeshare-free UI view of one object's grants. `Ver todo` / `Modificar todo`
 * are Rust `view_all` / `modify_all` (types.ts keeps the four basic flags).
 */
export type ObjectMatrixRow = ObjectCapabilityRow & {
  canViewAll: boolean;
  canModifyAll: boolean;
};

export type ObjectMatrixAction =
  | 'read'
  | 'create'
  | 'edit'
  | 'delete'
  | 'view_all'
  | 'modify_all';

/** Salesforce column order. Each is a Rust object action, stored as its own `<resource>:<action>`. */
export const OBJECT_MATRIX_ACTIONS: ReadonlyArray<ObjectMatrixAction> = [
  'read',
  'create',
  'edit',
  'delete',
  'view_all',
  'modify_all',
];

const OBJECT_MATRIX_ACTION_SET: ReadonlySet<string> = new Set(OBJECT_MATRIX_ACTIONS);

/** Actions the matrix owns on save: the six above plus the legacy `write` input alias. */
function isMatrixObjectAction(action: string): boolean {
  return OBJECT_MATRIX_ACTION_SET.has(action) || action === 'write';
}

export function isObjectLevelGrant(
  key: string,
  catalog: ReadonlyArray<ObjectCatalogEntry>,
): boolean {
  if (isTabGrantKey(key) || isAppAccessGrantKey(key)) return false;
  const [left = '', action = ''] = key.split(':');
  return (
    !left.includes('.') &&
    isMatrixObjectAction(action) &&
    catalog.some((o) => o.resource === left)
  );
}

const IMPLIES: Readonly<Record<ObjectMatrixAction, ReadonlyArray<ObjectMatrixAction>>> = {
  read: [],
  create: [],
  edit: ['read'],
  delete: [],
  view_all: ['read'],
  modify_all: ['view_all', 'read', 'edit', 'delete'],
};

function rowFlag(
  row: ObjectCapabilityRow & Partial<ObjectMatrixRow>,
  action: ObjectMatrixAction,
): boolean {
  switch (action) {
    case 'read':
      return row.canRead;
    case 'create':
      return row.canCreate;
    case 'edit':
      return row.canEdit;
    case 'delete':
      return row.canDelete;
    case 'view_all':
      return row.canViewAll === true;
    case 'modify_all':
      return row.canModifyAll === true;
  }
}

export function isObjectActionChecked(
  row: ObjectMatrixRow,
  action: ObjectMatrixAction,
): boolean {
  return rowFlag(row, action);
}

/**
 * Tick / untick one checkbox applying the Salesforce implications in the UI only
 * (modify_all ⇒ view_all + read + edit + delete; view_all ⇒ read; edit ⇒ read).
 * Ticking checks what the action implies; unticking clears whatever implies it.
 * Rust stores every action as an independent grant and enforces no implication itself, so
 * the implied actions are saved explicitly like any other checked box.
 */
export function toggleObjectAction(
  row: ObjectMatrixRow,
  action: ObjectMatrixAction,
  checked: boolean,
): ObjectMatrixRow {
  const flags: Record<ObjectMatrixAction, boolean> = {
    read: row.canRead,
    create: row.canCreate,
    edit: row.canEdit,
    delete: row.canDelete,
    view_all: row.canViewAll,
    modify_all: row.canModifyAll,
  };
  if (checked) {
    flags[action] = true;
    for (const implied of IMPLIES[action]) flags[implied] = true;
  } else {
    flags[action] = false;
    for (const other of OBJECT_MATRIX_ACTIONS) {
      if (IMPLIES[other].includes(action)) flags[other] = false;
    }
  }
  return {
    ...row,
    canRead: flags.read,
    canCreate: flags.create,
    canEdit: flags.edit,
    canDelete: flags.delete,
    canViewAll: flags.view_all,
    canModifyAll: flags.modify_all,
  };
}

export function isFieldLevelGrant(key: string): boolean {
  // Configuración de pestañas + Profile app access also contain dots —
  // they must not be treated as FLS or they get wiped on object save.
  if (isTabGrantKey(key) || isAppAccessGrantKey(key)) return false;
  const left = key.split(':')[0] ?? '';
  return left.includes('.');
}

/**
 * Convert a flat `resource:action` grant list into object matrix rows.
 *
 * Every action reads its exact Rust string; a legacy `:write` input counts as create + edit.
 */
export function grantsToMatrix(
  grants: ReadonlyArray<string>,
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): ObjectMatrixRow[] {
  const grantSet = new Set(grants);
  return catalog.map(({ resource, label }) => {
    const has = (action: string) => grantSet.has(`${resource}:${action}`);
    const legacyWrite = has('write');
    return {
      resource,
      label,
      canRead: has('read'),
      canCreate: has('create') || legacyWrite,
      canEdit: has('edit') || legacyWrite,
      canDelete: has('delete'),
      canViewAll: has('view_all'),
      canModifyAll: has('modify_all'),
    };
  });
}

/**
 * Convert matrix checkbox state into grant keys for the selected objects.
 * Preserves field-level and other non-object grants.
 */
export function matrixToGrants(
  rows: ReadonlyArray<ObjectCapabilityRow & Partial<ObjectMatrixRow>>,
  existingGrants: ReadonlyArray<string> = [],
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): string[] {
  const preserved = existingGrants.filter((key) => !isObjectLevelGrant(key, catalog));

  const next: string[] = [...preserved];
  for (const row of rows) {
    for (const action of OBJECT_MATRIX_ACTIONS) {
      if (rowFlag(row, action)) next.push(`${row.resource}:${action}`);
    }
  }
  return [...new Set(next)].sort();
}

export function grantsToFieldMatrix(
  grants: ReadonlyArray<string>,
  fieldCatalog: ReadonlyArray<FieldCatalogEntry> = [],
): FieldPermissionRow[] {
  const grantSet = new Set(grants);
  return fieldCatalog.map((field) => ({
    ...field,
    canRead: grantSet.has(fieldGrantKey(field.resource, field.fieldApiName, 'read')),
    canEdit: grantSet.has(fieldGrantKey(field.resource, field.fieldApiName, 'edit')),
  }));
}

export function fieldMatrixToGrants(
  rows: ReadonlyArray<FieldPermissionRow>,
  existingGrants: ReadonlyArray<string> = [],
): string[] {
  const preserved = existingGrants.filter((key) => !isFieldLevelGrant(key));
  const next: string[] = [...preserved];
  for (const row of rows) {
    if (row.canRead) {
      next.push(fieldGrantKey(row.resource, row.fieldApiName, 'read'));
    }
    if (row.canEdit) {
      next.push(fieldGrantKey(row.resource, row.fieldApiName, 'edit'));
    }
  }
  return [...new Set(next)].sort();
}

/** Merge object + field matrices into the final grant list. */
export function combineMatrices(
  objectRows: ReadonlyArray<ObjectCapabilityRow & Partial<ObjectMatrixRow>>,
  fieldRows: ReadonlyArray<FieldPermissionRow>,
  existingGrants: ReadonlyArray<string> = [],
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): string[] {
  const withoutOwned = existingGrants.filter(
    (key) => !isObjectLevelGrant(key, catalog) && !isFieldLevelGrant(key),
  );
  const fromObjects = matrixToGrants(objectRows, [], catalog);
  const fromFields = fieldMatrixToGrants(fieldRows, []);
  return [...new Set([...withoutOwned, ...fromObjects, ...fromFields])].sort();
}

/** True when every grant in the set is already allowed on the role. */
export function isSetFullyApplied(
  roleGrantKeys: ReadonlySet<string>,
  setGrants: ReadonlyArray<string>,
): boolean {
  if (setGrants.length === 0) return false;
  return setGrants.every((g) => roleGrantKeys.has(g));
}

export function emptyMatrix(
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): ObjectMatrixRow[] {
  return grantsToMatrix([], catalog);
}

export function emptyFieldMatrix(
  fieldCatalog: ReadonlyArray<FieldCatalogEntry> = [],
): FieldPermissionRow[] {
  return grantsToFieldMatrix([], fieldCatalog);
}

type ObjectFlsFlags = Pick<
  ObjectCapabilityRow,
  'canRead' | 'canCreate' | 'canEdit'
>;

/**
 * When Configuración de objetos Leer / Crear+Editar flip on, seed every field on
 * that object so FLS starts as "all open" and the admin can uncheck Name.
 * Turning object access off clears the matching field flags.
 */
export function seedFieldMatrixFromObjectChange(
  fields: ReadonlyArray<FieldPermissionRow>,
  resource: string,
  previous: ObjectFlsFlags,
  next: ObjectFlsFlags,
): FieldPermissionRow[] {
  const prevWrite = previous.canCreate || previous.canEdit;
  const nextWrite = next.canCreate || next.canEdit;
  const readOn = next.canRead && !previous.canRead;
  const writeOn = nextWrite && !prevWrite;
  const readOff = !next.canRead && previous.canRead;
  const writeOff = !nextWrite && prevWrite;

  if (!readOn && !writeOn && !readOff && !writeOff) return [...fields];

  return fields.map((field) => {
    if (field.resource !== resource) return field;
    let { canRead, canEdit } = field;
    if (readOn) canRead = true;
    if (writeOn) {
      canRead = true;
      canEdit = true;
    }
    if (writeOff) canEdit = false;
    if (readOff) {
      canRead = false;
      canEdit = false;
    }
    return { ...field, canRead, canEdit };
  });
}

/**
 * Conjuntos de permisos that only have object CRUD (no FLS rows yet) stay
 * fail-open until saved. Persist all-open FLS on save so unchecking Name
 * afterwards actually enforces.
 */
export function seedUncheckedFieldsFromObject(
  fields: ReadonlyArray<FieldPermissionRow>,
  objects: ReadonlyArray<ObjectCapabilityRow>,
): FieldPermissionRow[] {
  const resources = new Set(
    objects
      .filter((row) => row.canRead || row.canCreate || row.canEdit)
      .filter((row) => {
        const rows = fields.filter((field) => field.resource === row.resource);
        return rows.length > 0 && rows.every((field) => !field.canRead && !field.canEdit);
      })
      .map((row) => row.resource),
  );
  if (resources.size === 0) return [...fields];

  return fields.map((field) => {
    if (!resources.has(field.resource)) return field;
    const objectRow = objects.find((row) => row.resource === field.resource);
    if (!objectRow) return field;
    const write = objectRow.canCreate || objectRow.canEdit;
    return {
      ...field,
      canRead: objectRow.canRead || write,
      canEdit: write,
    };
  });
}
