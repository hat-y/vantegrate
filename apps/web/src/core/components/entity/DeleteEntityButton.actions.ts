'use server';

import { softDeleteRecord } from '@/core/lib/customObjectsClient';
import { actionFailure } from './actionErrors';

export async function deleteEntity(input: {
  apiName: string;
  recordId: string;
}): Promise<{ error: string } | void> {
  try {
    await softDeleteRecord(input);
  } catch (err) {
    return actionFailure(err, 'No se pudo eliminar el registro. Intentá de nuevo.');
  }
}
