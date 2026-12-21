'use client';

/**
 * Field-level access of the person on Arconte documents (S5). Follows the backend rule
 * (`arconte_documents::field_allowed`): closed by default — no field grant, no access, whatever
 * the object grant — and `setup:manage` passes. Deliberately NOT `fieldCapabilitiesFromGrants`,
 * which fails open while a resource has no field grants; other resources keep that behaviour.
 *
 * Keys are `arconte_documents.<apiName>:read|edit` (`:edit` implies read), the object needs
 * `arconte_documents:edit` for a field to be editable (PATCH asks for both).
 */

import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { fieldGrantKey } from '@/core/setup/permissions/fieldCatalog';
import { ARCONTE_FIELD_KEYS, ARCONTE_RESOURCE } from '@/core/setup/permissions/arconteFields';

const SETUP_MANAGE = 'setup:manage';

export interface ArconteFieldAccess {
  canRead: (key: string) => boolean;
  canEdit: (key: string) => boolean;
  /** Edit on every field (Releer overwrites all of them). */
  editAll: boolean;
  /** Read on every field (Exportar writes all of them to the file). */
  readAll: boolean;
}

/** `null` (permissions not known yet, or `/me` failed) is closed. */
export function arconteFieldAccess(grants: ReadonlySet<string> | null): ArconteFieldAccess {
  const admin = grants?.has(SETUP_MANAGE) === true;
  const objectEdit = admin || grants?.has(`${ARCONTE_RESOURCE}:edit`) === true;
  const canEdit = (key: string) =>
    admin || (objectEdit && grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'edit')) === true);
  const canRead = (key: string) =>
    admin ||
    grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'read')) === true ||
    grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'edit')) === true;
  return {
    canRead,
    canEdit,
    editAll: ARCONTE_FIELD_KEYS.every(canEdit),
    readAll: ARCONTE_FIELD_KEYS.every(canRead),
  };
}

export function useArconteFieldAccess(): { access: ArconteFieldAccess; loading: boolean } {
  const { permissions, loading, error } = useEffectivePermissions();
  return { access: arconteFieldAccess(error ? null : permissions), loading };
}
