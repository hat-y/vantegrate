import { fieldGrantKey } from '@/core/setup/permissions/fieldCatalog';
import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';
import { capabilitiesFromGrants } from './capabilitiesFromGrants';

export type FieldAccess = {
  canRead: boolean;
  /** Object Edit ∧ FLS Edit — inline / patch / edit form. */
  canEdit: boolean;
  /** Object Create ∧ FLS Edit — the server asks edit on every field a create writes. */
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

const ALWAYS_READABLE = 'Name';
const ORDER_NUMBER = 'orderNumber';
const ORDER_API_NAME = 'Order';

function payloadKey(fieldApiName: string): string {
  const trimmed = fieldApiName.trim();
  return trimmed.endsWith('__c') ? trimmed.slice(0, -3) : trimmed;
}

/**
 * Mirror of the server rule (`records.rs` `field_allowed`), fail-closed like Salesforce: a field
 * is readable only with `<resource>.<field>:read` or `:edit`, writable (edit and create alike)
 * only with `:edit`, and no field grant means no access whatever the object grants say. The
 * exceptions are `Name` and, on Order, `orderNumber`: readable by whoever reaches the record,
 * never writable without the grant. The object capability still gates the screen itself.
 */
export function fieldCapabilitiesFromGrants(
  apiName: string,
  fieldApiName: string,
  grants: readonly string[],
): FieldAccess {
  const resource = permissionResourceFromApiName(apiName);
  const objectCaps = capabilitiesFromGrants(apiName, grants);
  const keys = new Set(grants);
  const key = payloadKey(fieldApiName);
  const flsEdit = hasFieldGrant(resource, fieldApiName, 'edit', keys);
  const flsRead =
    flsEdit ||
    hasFieldGrant(resource, fieldApiName, 'read', keys) ||
    key === ALWAYS_READABLE ||
    (key === ORDER_NUMBER && apiName === ORDER_API_NAME);

  return {
    canRead: objectCaps.has('read') && flsRead,
    canEdit: objectCaps.has('edit') && flsEdit,
    canCreate: objectCaps.has('create') && flsEdit,
  };
}
