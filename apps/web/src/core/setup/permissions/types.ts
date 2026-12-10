/**
 * Setup → Permisos domain types.
 *
 * Maps the bravik-back Salesforce-style model:
 *   - Conjuntos de permisos hold `resource:action` grant keys
 *   - Roles are only a visibility hierarchy (ADR-0002); there are no profiles or role grants
 *   - Assignment of a conjunto de permisos or Group is to Users (by id; the list shows email)
 *   - Wire DTOs are the typeshare types of `@vantegrate/api-types` (never redefined here)
 */

import type {
  AssignableUser,
  Assignment,
  Component,
  Group,
  MutingSet,
  PermissionSet,
} from '@vantegrate/api-types';

export type ObjectAction = 'read' | 'create' | 'edit' | 'delete';

export type ObjectCapabilityRow = {
  resource: string;
  label: string;
  canRead: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

/**
 * Rust renders an empty description / unset audit names as `null` although typeshare emits
 * `field?: T` for `Option<T>` (api-types README gap), so the nullable members are widened here.
 */
export type PermissionSetDto = Omit<
  PermissionSet,
  'description' | 'createdBy' | 'lastModifiedBy'
> & {
  description: string | null;
  createdBy?: string | null;
  lastModifiedBy?: string | null;
};

/** One member of an RFC 9457 `errors[]` (`pointer` is a JSON pointer such as `/defaultAppSlug`). */
export type SetupFieldError = { pointer: string; detail: string };

export type SetupApiError = {
  message: string;
  code?: string;
  status?: number;
  fieldErrors?: SetupFieldError[];
};

/** The detail the backend reported for one request field (by JSON pointer), if any. */
export function fieldErrorFor(err: unknown, pointer: string): string | null {
  const list = err && typeof err === 'object' ? (err as SetupApiError).fieldErrors : undefined;
  return list?.find((e) => e.pointer === pointer)?.detail ?? null;
}

/** One row of `GET /api/v1/users`: users are identified by `email`; the role is optional. */
export type AssignableUserDto = AssignableUser;

/** One row of `/permission-sets/:key/assignments` (user by `email`, optional expiration). */
export type PermissionSetAssignmentDto = Assignment;

export type PermissionSetGroupComponentDto = Component;

export type PermissionSetGroupDto = Omit<
  Group,
  'description' | 'createdBy' | 'lastModifiedBy' | 'mutingSetKey' | 'defaultAppSlug'
> & {
  /** Slug of the group's initial app; `null` (typeshare: absent) when none. */
  defaultAppSlug?: string | null;
  description: string | null;
  /** Key of the group's muting set; `null` (typeshare: absent) when it has none. */
  mutingSetKey?: string | null;
  createdBy?: string | null;
  lastModifiedBy?: string | null;
};

/** One row of `/permission-set-groups/:key/assignments`. */
export type PermissionSetGroupAssignmentDto = Assignment;

/** A group's muting set (`description` is `null` when empty although typeshare emits `?: string`). */
export type MutingSetDto = Omit<MutingSet, 'description'> & {
  description: string | null;
};
