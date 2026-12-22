'use server';

import { userMessage } from '@/core/lib/errors/userError';
import { softDeleteRecord } from '@/core/lib/customObjectsClient';

/**
 * Soft-delete many records sequentially. Stops collecting after the first
 * failure so the UI can surface a partial-success message.
 */
export async function bulkDeleteEntities(input: {
  apiName: string;
  recordIds: string[];
}): Promise<{ deleted: number; failedId?: string; error?: string }> {
  let deleted = 0;
  for (const recordId of input.recordIds) {
    try {
      await softDeleteRecord({ apiName: input.apiName, recordId });
      deleted += 1;
    } catch (err) {
      return {
        deleted,
        failedId: recordId,
        error: userMessage(err, 'No se pudo eliminar'),
      };
    }
  }
  return { deleted };
}
