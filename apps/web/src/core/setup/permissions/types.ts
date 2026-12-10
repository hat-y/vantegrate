/**
 * Setup → Permisos domain types.
 *
 * Maps the bravik-back Salesforce-style model:
 *   - Permission Sets hold `resource:action` grant keys
 *   - Roles are only a visibility hierarchy (ADR-0002); there are no profiles or role grants
 *   - Assignment of a Permission Set or Group is to Users (by id; the list shows email)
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

export type SetupApiError = {
  message: string;
  code?: string;
  status?: number;
};

/**
 * One row of `GET /api/v1/users`. `username`, `roleKey` and `roleLabel` are shims for the
 * components that still render them (migrated to `email` with the muting/assignment unit): the
 * client fills `username` with `email` and an unset role (a visibility-tree position) with ''.
 */
export type AssignableUserDto = Omit<AssignableUser, 'roleKey' | 'roleLabel'> & {
  username: string;
  roleKey: string;
  roleLabel: string;
};

/** One row of `/permission-sets/:key/assignments` (user by `email`, optional expiration). */
export type PermissionSetAssignmentDto = Assignment;

export type PermissionSetGroupComponentDto = Component;

export type PermissionSetGroupDto = Omit<
  Group,
  'description' | 'createdBy' | 'lastModifiedBy' | 'mutingSetKey'
> & {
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
