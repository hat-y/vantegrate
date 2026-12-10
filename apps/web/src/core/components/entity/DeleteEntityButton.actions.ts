'use server';

import { softDeleteRecord } from '@/core/lib/customObjectsClient';

export async function deleteEntity(input: {
  apiName: string;
  recordId: string;
}): Promise<void> {
  await softDeleteRecord(input);
}
