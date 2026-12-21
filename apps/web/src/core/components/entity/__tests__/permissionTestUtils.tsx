import React from 'react';
import { permissionResourceFromApiName } from '@/core/setup/permissions/resourceKey';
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

/** `/me` keys of a person who may read the object and each of the given fields. */
export function readGrants(
  objectKey: string,
  fieldApiNames: readonly string[],
): string[] {
  const resource = permissionResourceFromApiName(objectKey);
  return [
    `${resource}:read`,
    ...fieldApiNames.map((name) => `${resource}.${name}:read`),
  ];
}
