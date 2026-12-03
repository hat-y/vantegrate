'use client';

// ---------------------------------------------------------------------------
// PermissionProvider — client context for table-level CRUD capabilities.
//
// EntityScreen (RSC) resolves permissions once and passes the serializable
// value here. List/detail affordances and InlineEditableFieldRow read via
// usePermissions() instead of prop-drilling booleans through every layer.
// ---------------------------------------------------------------------------

import { createContext, useContext, type ReactNode } from 'react';
import type { NavProfile } from '@/core/navigation/types';
import {
  fieldCapabilitiesFromGrants,
  type FieldAccess,
  OPEN_FIELD_ACCESS,
} from '@/custom/lib/permissions/fieldCapabilitiesFromGrants';

export type { FieldAccess };

export interface PermissionContextValue {
  apiName: string;
  canRead: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  profile: NavProfile;
  /** Effective `/me` keys. Missing/empty → FLS fail-open to object CRUD. */
  grants?: readonly string[];
}

const PermissionContext = createContext<PermissionContextValue | null>(null);

export function PermissionProvider({
  value,
  children,
}: {
  value: PermissionContextValue;
  children: ReactNode;
}) {
  return (
    <PermissionContext.Provider value={value}>
      {children}
    </PermissionContext.Provider>
  );
}

export function usePermissions(): PermissionContextValue {
  const value = useContext(PermissionContext);
  if (!value) {
    throw new Error('usePermissions must be used inside PermissionProvider');
  }
  return value;
}

export function fieldAccessFromContext(
  perms: PermissionContextValue | null | undefined,
  fieldApiName: string,
): FieldAccess {
  if (!perms) return OPEN_FIELD_ACCESS;
  const grants = perms.grants ?? [];
  if (grants.length === 0) {
    return {
      canRead: perms.canRead,
      canEdit: perms.canEdit,
      canCreate: perms.canCreate,
    };
  }
  return fieldCapabilitiesFromGrants(perms.apiName, fieldApiName, grants);
}

/** FLS for one field. Outside PermissionProvider → all open (tests / legacy). */
export function useFieldAccess(fieldApiName: string): FieldAccess {
  const perms = useContext(PermissionContext);
  return fieldAccessFromContext(perms, fieldApiName);
}
