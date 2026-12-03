'use server';

import { restoreRecord } from '@/custom/lib/customObjectsClient';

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
}): Promise<void> {
  await restoreRecord(input);
}
