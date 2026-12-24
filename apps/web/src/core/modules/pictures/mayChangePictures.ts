import { fieldCapabilitiesFromGrants } from '@/core/lib/permissions/fieldCapabilitiesFromGrants';

/** As the server asks it: edit on the product and on its pictures field. */
export function mayChangePictures(grants: readonly string[] | undefined): boolean {
  return fieldCapabilitiesFromGrants('Product', 'imageKeys', grants ?? []).canEdit;
}

/** Whether a record of the object gets its pictures right after it is created, by this person. */
export function takesPictures(objectKey: string, grants: readonly string[] | undefined): boolean {
  return objectKey === 'Product' && mayChangePictures(grants);
}
