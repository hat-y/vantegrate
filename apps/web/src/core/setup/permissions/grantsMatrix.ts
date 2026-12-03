import {
  FALLBACK_OBJECT_CATALOG,
  type FieldCatalogEntry,
  type ObjectCatalogEntry,
} from './objectCatalog';
import { fieldGrantKey, type FieldPermissionRow } from './fieldCatalog';
import { isAppAccessGrantKey } from './appAccess';
import { isTabGrantKey } from './tabCatalog';
import type { ObjectCapabilityRow } from './types';

function isObjectLevelGrant(
  key: string,
  catalog: ReadonlyArray<ObjectCatalogEntry>,
): boolean {
  if (isTabGrantKey(key) || isAppAccessGrantKey(key)) return false;
  const left = key.split(':')[0] ?? '';
  return !left.includes('.') && catalog.some((o) => o.resource === left);
}

function isFieldLevelGrant(key: string): boolean {
  // Tab Settings + Profile app access also contain dots —
  // they must not be treated as FLS or they get wiped on object save.
  if (isTabGrantKey(key) || isAppAccessGrantKey(key)) return false;
  const left = key.split(':')[0] ?? '';
  return left.includes('.');
}

/**
 * Convert a flat `resource:action` grant list into object matrix rows.
 *
 * Crear / Editar share `:write`. Eliminar is independent `:delete`.
 */
export function grantsToMatrix(
  grants: ReadonlyArray<string>,
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): ObjectCapabilityRow[] {
  const grantSet = new Set(grants);
  return catalog.map(({ resource, label }) => {
    const canRead = grantSet.has(`${resource}:read`);
    const canWrite = grantSet.has(`${resource}:write`);
    const canDelete = grantSet.has(`${resource}:delete`);
    return {
      resource,
      label,
      canRead,
      canCreate: canWrite,
      canEdit: canWrite,
      canDelete,
    };
  });
}

/**
 * Convert matrix checkbox state into grant keys for the selected objects.
 * Preserves field-level and other non-object grants.
 */
export function matrixToGrants(
  rows: ReadonlyArray<ObjectCapabilityRow>,
  existingGrants: ReadonlyArray<string> = [],
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): string[] {
  const preserved = existingGrants.filter((key) => !isObjectLevelGrant(key, catalog));

  const next: string[] = [...preserved];
  for (const row of rows) {
    if (row.canRead) next.push(`${row.resource}:read`);
    if (row.canCreate || row.canEdit) {
      next.push(`${row.resource}:write`);
    }
    if (row.canDelete) {
      next.push(`${row.resource}:delete`);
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
  objectRows: ReadonlyArray<ObjectCapabilityRow>,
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

/**
 * Diff desired allow-set vs current role grants for a scoped key universe.
 * Only keys in `ownedKeys` are allowed/denied; unrelated grants stay untouched.
 */
export function diffRoleGrants(
  desiredKeys: ReadonlyArray<string>,
  currentKeys: ReadonlySet<string>,
  ownedKeys: ReadonlySet<string>,
): Array<{ permissionKey: string; effect: 'allow' | 'deny' }> {
  const desired = new Set(desiredKeys.filter((k) => ownedKeys.has(k)));
  const patch: Array<{ permissionKey: string; effect: 'allow' | 'deny' }> = [];
  for (const key of ownedKeys) {
    const want = desired.has(key);
    const have = currentKeys.has(key);
    if (want && !have) patch.push({ permissionKey: key, effect: 'allow' });
    if (!want && have) patch.push({ permissionKey: key, effect: 'deny' });
  }
  return patch;
}

export function emptyMatrix(
  catalog: ReadonlyArray<ObjectCatalogEntry> = FALLBACK_OBJECT_CATALOG,
): ObjectCapabilityRow[] {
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
 * When Object Settings Leer / Crear+Editar flip on, seed every field on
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
 * Permission Sets that only have object CRUD (no FLS rows yet) stay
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
