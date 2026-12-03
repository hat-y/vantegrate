import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';
import type { Capability } from './types';

/**
 * Map effective RBAC keys (`resource:action`) onto one object's CRUD flags.
 *
 * Same resource derivation as bravik-back `deriveApiNamePermission`:
 *   Customer → customers:read|write|delete
 *   Project__c → project:read|write|delete
 *
 * Crear and Editar share `:write` (Setup object matrix). `:view_all` /
 * `:modify_all` are OWD bypasses that still imply table read / write.
 */
export function capabilitiesFromGrants(
  apiName: string,
  grants: readonly string[],
): Set<Capability> {
  const resource = permissionResourceFromApiName(apiName);
  const keys = new Set(grants);
  const caps = new Set<Capability>();

  if (keys.has(`${resource}:read`) || keys.has(`${resource}:view_all`)) {
    caps.add('read');
  }
  if (keys.has(`${resource}:write`) || keys.has(`${resource}:modify_all`)) {
    caps.add('create');
    caps.add('edit');
  }
  if (keys.has(`${resource}:delete`)) {
    caps.add('delete');
  }

  return caps;
}
