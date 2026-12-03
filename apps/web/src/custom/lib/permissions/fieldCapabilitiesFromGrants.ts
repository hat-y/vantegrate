import { fieldGrantKey } from '@/core/setup/permissions/fieldCatalog';
import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';
import { capabilitiesFromGrants } from './capabilitiesFromGrants';

export type FieldAccess = {
  canRead: boolean;
  /** Object Edit ∧ FLS Edit — inline / patch / edit form. */
  canEdit: boolean;
  /** Object Create ∧ FLS Read — populate on create (Name read-only still typable). */
  canCreate: boolean;
};

export const OPEN_FIELD_ACCESS: FieldAccess = {
  canRead: true,
  canEdit: true,
  canCreate: true,
};

/** Payload key `Name` and stored `Name__c` share one FLS row. */
export function fieldApiNameVariants(fieldApiName: string): string[] {
  const trimmed = fieldApiName.trim();
  if (!trimmed) return [];
  if (trimmed.endsWith('__c')) {
    const base = trimmed.slice(0, -3);
    return base ? [trimmed, base] : [trimmed];
  }
  return [trimmed, `${trimmed}__c`];
}

export function resourceHasFlsGrants(
  resource: string,
  grants: readonly string[],
): boolean {
  const prefix = `${resource}.`;
  return grants.some((key) => {
    const left = key.split(':')[0] ?? '';
    return left.startsWith(prefix);
  });
}

function hasFieldGrant(
  resource: string,
  fieldApiName: string,
  action: 'read' | 'edit',
  keys: ReadonlySet<string>,
): boolean {
  return fieldApiNameVariants(fieldApiName).some((name) =>
    keys.has(fieldGrantKey(resource, name, action)),
  );
}

/**
 * Salesforce FLS: object CRUD ∧ field read/edit.
 *
 * No `resource.field:*` keys for this object → fail-open to object CRUD
 * (roles that only have `customers:write` keep seeing every field).
 * Once any FLS key exists, unspecified fields are denied.
 */
export function fieldCapabilitiesFromGrants(
  apiName: string,
  fieldApiName: string,
  grants: readonly string[],
): FieldAccess {
  const resource = permissionResourceFromApiName(apiName);
  const objectCaps = capabilitiesFromGrants(apiName, grants);
  const objectRead = objectCaps.has('read');
  const objectEdit = objectCaps.has('edit');
  const objectCreate = objectCaps.has('create');

  if (!resourceHasFlsGrants(resource, grants)) {
    return {
      canRead: objectRead,
      canEdit: objectEdit,
      canCreate: objectCreate,
    };
  }

  const keys = new Set(grants);
  const flsEdit = hasFieldGrant(resource, fieldApiName, 'edit', keys);
  const flsRead = flsEdit || hasFieldGrant(resource, fieldApiName, 'read', keys);

  return {
    canRead: objectRead && flsRead,
    canEdit: objectEdit && flsEdit,
    canCreate: objectCreate && flsRead,
  };
}
