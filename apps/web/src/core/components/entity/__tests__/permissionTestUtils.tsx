import React from 'react';
import {
  PermissionProvider,
  type PermissionContextValue,
} from '../PermissionProvider';

export const ALL_ALLOWED_PERMISSIONS: PermissionContextValue = {
  apiName: 'Customer',
  canRead: true,
  canCreate: true,
  canEdit: true,
  canDelete: true,
  profile: 'admin',
};

/** Wrap UI under a permissive PermissionProvider for component tests. */
export function withPermissions(
  ui: React.ReactElement,
  overrides: Partial<PermissionContextValue> = {},
): React.ReactElement {
  return (
    <PermissionProvider value={{ ...ALL_ALLOWED_PERMISSIONS, ...overrides }}>
      {ui}
    </PermissionProvider>
  );
}
