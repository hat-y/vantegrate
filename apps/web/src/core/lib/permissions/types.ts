import type { NavProfile } from '@/core/navigation/types';

/**
 * Permission primitives shared across the permissions layer.
 *
 * Capabilities follow CRUD semantics scoped to a single Lightning
 * Web Component / table row.
 */
export type Capability = 'read' | 'create' | 'edit' | 'delete';

/**
 * A plain-object lookup keyed by table API name (e.g. "Customer",
 * "Order", "CustomObject__c"). Each value is a Set of capabilities
 * granted to the resolved profile on that table.
 *
 * This shape is intentionally a POJO so profile-map helpers can return
 * it with zero deserialisation cost. Operate table CRUD now derives
 * flags from `/api/auth/me` grant keys via `capabilitiesFromGrants`.
 *
 * The `Record<string, Set<Capability>>` form is the most permissive
 * shape and accepts arbitrary apiName keys without losing structural
 * type information on the value.
 */
export type CapabilityMap = Record<string, Set<Capability>>;

/**
 * Resolved boolean permissions for a single table API name.
 *
 * Returned by `resolveTablePermissions` as a flat, branch-free
 * answer that table-render guards can consume directly.
 * `profile` is included so UI empty-states and PermissionProvider
 * can show localized copy without a second JWT read.
 */
export interface ResolvedTablePermissions {
  apiName: string;
  canRead: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  profile: NavProfile;
  /** Effective `/me` keys. Empty → every field closed (FLS is fail-closed). */
  grants: readonly string[];
}
