/**
 * Field permission helpers for Setup → Field Permissions.
 *
 * Keys persist as `resource.fieldApiName:read` / `:edit` and are
 * upserted by bravik-back when first saved on a conjunto de permisos.
 */

export type { FieldCatalogEntry } from './objectCatalog';

export type FieldPermissionRow = {
  resource: string;
  objectLabel: string;
  fieldApiName: string;
  fieldLabel: string;
  canRead: boolean;
  canEdit: boolean;
};

export function fieldGrantKey(
  resource: string,
  fieldApiName: string,
  action: 'read' | 'edit',
): string {
  return `${resource}.${fieldApiName}:${action}`;
}
