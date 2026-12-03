/**
 * Setup → Permisos domain types.
 *
 * Maps the bravik-back Salesforce-style model:
 *   - Permission Sets hold `resource:action` grant keys
 *   - Roles (admin / operator / viewer) are the Setup "Profiles"
 *   - Assignment of a Permission Set is to Users (Manage Assignments)
 *   - Object matrix: Leer → `:read`; Crear/Editar → `:write`; Eliminar → `:delete`
 */

export type ObjectAction = 'read' | 'create' | 'edit' | 'delete';

export type ObjectCapabilityRow = {
  resource: string;
  label: string;
  canRead: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

export type PermissionSetDto = {
  id: string;
  key: string;
  label: string;
  description: string | null;
  grants: string[];
  /** ISO timestamp from bravik-back `created_at`. */
  createdAt?: string;
  /** ISO timestamp from bravik-back `updated_at`. */
  updatedAt?: string;
  /** Display name of creator (not a user id). */
  createdBy?: string | null;
  /** Display name of last editor (not a user id). */
  lastModifiedBy?: string | null;
};

export type RoleKey = 'admin' | 'operator' | 'viewer';

export type RoleGrant = {
  permissionKey: string;
  effect: 'allow' | 'deny';
};

export type RolePermissionsDto = {
  key: RoleKey;
  displayName: string;
  grants: RoleGrant[];
};

export type SetupApiError = {
  message: string;
  code?: string;
  status?: number;
};

export type AssignableUserDto = {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  roleKey: string;
  roleLabel: string;
  createdAt?: string;
};

export type PermissionSetAssignmentDto = {
  userId: string;
  username: string;
  displayName: string;
  grantedAt: string;
  expirationDate: string | null;
};

export type PermissionSetGroupComponentDto = {
  id: string;
  key: string;
  label: string;
};

export type PermissionSetGroupDto = {
  id: string;
  key: string;
  label: string;
  description: string | null;
  componentSets: PermissionSetGroupComponentDto[];
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string | null;
  lastModifiedBy?: string | null;
};

export type PermissionSetGroupAssignmentDto = {
  userId: string;
  username: string;
  displayName: string;
  grantedAt: string;
};
