'use client';

/**
 * Field-level access of the person on Arconte documents (S5). Follows the backend rule
 * (`arconte_documents::field_allowed`): closed by default — no field grant, no access, whatever
 * the object grant — and `setup:manage` passes nothing: an administrator holds the grants in its
 * permission set like anyone. Same closed rule as `fieldCapabilitiesFromGrants` for records, minus
 * its always-readable `Name`: documents have no such field.
 *
 * Keys are `arconte_documents.<apiName>:read|edit` (`:edit` implies read), the object needs
 * `arconte_documents:edit` for a field to be editable (PATCH asks for both).
 */

import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';
import { fieldGrantKey } from '@/core/setup/permissions/fieldCatalog';
import { ARCONTE_FIELD_KEYS, ARCONTE_RESOURCE } from '@/core/setup/permissions/arconteFields';

// The grants the server asks of each action (backend/tests/fixtures/sellium_arconte_routes.txt).
const APPROVE_GRANT = 'tool.arconte_approve:execute';
const EXPORT_GRANT = 'tool.arconte_export:execute';
const REPROCESS_GRANT = 'tool.arconte_reprocess:execute';
const VOID_GRANT = 'tool.arconte_void:execute';

export interface ArconteFieldAccess {
  canRead: (key: string) => boolean;
  canEdit: (key: string) => boolean;
  /** Edit on every field (Releer overwrites all of them). */
  editAll: boolean;
  /** Subir documentos. */
  canUpload: boolean;
  /** At least one field may be changed, so there can be something to save. */
  editAny: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canExport: boolean;
  /** «Releer» is shown: object edit plus its grant; `canReread` says whether it can run. */
  offersReread: boolean;
  /** Releer: edit on every field plus the user-run feature's own grant. */
  canReread: boolean;
  /** Anular documento: its own grant. */
  canVoid: boolean;
  /** Read on every field (Exportar writes all of them to the file). */
  readAll: boolean;
}

/** `null` (permissions not known yet, or `/me` failed) is closed. */
export function arconteFieldAccess(grants: ReadonlySet<string> | null): ArconteFieldAccess {
  const objectEdit = grants?.has(`${ARCONTE_RESOURCE}:edit`) === true;
  const canEdit = (key: string) =>
    objectEdit && grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'edit')) === true;
  const canRead = (key: string) =>
    grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'read')) === true ||
    grants?.has(fieldGrantKey(ARCONTE_RESOURCE, key, 'edit')) === true;
  const editAll = ARCONTE_FIELD_KEYS.every(canEdit);
  return {
    canRead,
    canEdit,
    editAll,
    canUpload: objectEdit,
    editAny: ARCONTE_FIELD_KEYS.some(canEdit),
    canDelete: grants?.has(`${ARCONTE_RESOURCE}:delete`) === true,
    canApprove: grants?.has(APPROVE_GRANT) === true,
    canExport: grants?.has(EXPORT_GRANT) === true,
    offersReread: objectEdit && grants?.has(REPROCESS_GRANT) === true,
    canReread: editAll && grants?.has(REPROCESS_GRANT) === true,
    canVoid: grants?.has(VOID_GRANT) === true,
    readAll: ARCONTE_FIELD_KEYS.every(canRead),
  };
}

export function useArconteFieldAccess(): {
  access: ArconteFieldAccess;
  loading: boolean;
  /** `/me` failed: closed, but not a refusal. */
  unavailable: boolean;
} {
  const { permissions, loading, error } = useEffectivePermissions();
  return { access: arconteFieldAccess(error ? null : permissions), loading, unavailable: Boolean(error) };
}
