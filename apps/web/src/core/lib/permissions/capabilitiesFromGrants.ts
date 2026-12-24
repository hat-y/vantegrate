import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';
import type { Capability } from './types';

/**
 * Map effective RBAC keys (`resource:action`, as Rust `GET /api/v1/auth/me` renders them) onto
 * one object's CRUD flags. Rust object actions are exactly read, create, edit, delete, view_all,
 * modify_all and it never emits `:write` (core-types grants.rs).
 *
 *   Customer → customers:read|create|edit|delete
 *   Project__c → project:read|create|edit|delete
 *
 * Each flag needs its own key (Rust `require(object, action)`), fail-closed: `:write` means
 * nothing, and `:view_all` / `:modify_all` only widen record visibility, they grant no table
 * capability by themselves.
 */
export function capabilitiesFromGrants(
  apiName: string,
  grants: readonly string[],
): Set<Capability> {
  const resource = permissionResourceFromApiName(apiName);
  const keys = new Set(grants);
  const caps = new Set<Capability>();

  if (keys.has(`${resource}:read`)) caps.add('read');
  if (keys.has(`${resource}:create`)) caps.add('create');
  if (keys.has(`${resource}:edit`)) caps.add('edit');
  if (keys.has(`${resource}:delete`)) caps.add('delete');

  return caps;
}

/**
 * Whether no record of the object is out of this person's sight. Without it an empty list may only
 * be a list of records they were not given, so it cannot be said that there are none.
 */
export function seesEveryRecord(apiName: string, grants: readonly string[]): boolean {
  const resource = permissionResourceFromApiName(apiName);
  return grants.includes(`${resource}:view_all`) || grants.includes(`${resource}:modify_all`);
}
