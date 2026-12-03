import { resolveTablePermissions } from './resolveTablePermissions';
import { fieldCapabilitiesFromGrants } from './fieldCapabilitiesFromGrants';
import type { Capability } from './types';
import { CustomObjectError } from '@/custom/types/customObjects';

export type RequireCapabilityResult = {
  profile: 'admin' | 'agent' | 'user';
  grants: readonly string[];
};

/**
 * Server-side guard that throws when the resolved profile lacks a
 * required capability on the given table API name.
 *
 * - `read` missing → 404 OBJECT_NOT_FOUND (existence-leak prevention;
 *   the caller cannot distinguish "table hidden" from "no record").
 * - `create | edit | delete` missing → 403 FORBIDDEN.
 * - `fieldApiName` + FLS deny → 403 FIELD_PERMISSION.
 *
 * Returns `{ profile, grants }` on success so callers can filter payloads.
 */
export async function requireCapability(input: {
  apiName: string;
  capability: Capability;
  fieldApiName?: string;
}): Promise<RequireCapabilityResult> {
  const resolved = await resolveTablePermissions({ apiName: input.apiName });

  // Existence-leak prevention: a missing read capability returns 404,
  // not 403, so the caller cannot infer that the table exists.
  if (input.capability === 'read' && !resolved.canRead) {
    throw new CustomObjectError(
      404,
      'OBJECT_NOT_FOUND',
      'No se encontro el objeto solicitado.',
    );
  }

  if (input.capability === 'create' && !resolved.canCreate) {
    throw new CustomObjectError(
      403,
      'FORBIDDEN',
      'No tenes permisos para crear en este objeto.',
    );
  }

  if (input.capability === 'edit' && !resolved.canEdit) {
    throw new CustomObjectError(
      403,
      'FORBIDDEN',
      'No tenes permisos para modificar este objeto.',
    );
  }

  if (input.capability === 'delete' && !resolved.canDelete) {
    throw new CustomObjectError(
      403,
      'FORBIDDEN',
      'No tenes permisos para eliminar este objeto.',
    );
  }

  if (input.fieldApiName && input.capability !== 'delete') {
    const fls = fieldCapabilitiesFromGrants(
      input.apiName,
      input.fieldApiName,
      resolved.grants,
    );
    const allowed =
      input.capability === 'read'
        ? fls.canRead
        : input.capability === 'create'
          ? fls.canCreate
          : fls.canEdit;
    if (!allowed) {
      throw new CustomObjectError(
        403,
        'FIELD_PERMISSION',
        input.capability === 'read'
          ? 'No tenés permiso para ver este campo.'
          : 'No tenés permiso para editar este campo.',
      );
    }
  }

  return { profile: resolved.profile, grants: resolved.grants ?? [] };
}
