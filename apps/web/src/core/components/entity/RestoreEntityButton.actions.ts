'use server';

import { restoreRecord } from '@/core/lib/customObjectsClient';
import { actionFailure } from './actionErrors';

/**
 * Server action backing <RestoreEntityButton>.
 *
 * Pairs with DeleteEntityButton.actions.ts:deleteEntity so the record detail
 * surface offers a reversible delete. The backend contract is identical:
 *   POST /api/objects/:apiName/records/:recordId/restore
 *
 * Server-side we just delegate to the typed client — the BFF and backend
 * handle the JWT forwarding and the audit write.
 */
export async function restoreEntity(input: {
  apiName: string;
  recordId: string;
}): Promise<{ error: string } | void> {
  try {
    await restoreRecord(input);
  } catch (err) {
    return actionFailure(err, 'No se pudo restaurar el registro. Intentá de nuevo.');
  }
}
