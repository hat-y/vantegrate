'use server';

import { softDeleteRecord } from '@/custom/lib/customObjectsClient';

export async function deleteEntity(input: {
  apiName: string;
  recordId: string;
}): Promise<void> {
  await softDeleteRecord(input);
}
