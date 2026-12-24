/** The products an order can add (server only), with the price and the stock of each. */

import { listRecords } from '@/core/lib/customObjectsClient';
import { optionFacts, type LookupOption } from '@/core/components/forms/lookupOptions';
import { recordName } from './lookupNames';
import { isSqlOrderApiName } from './sqlOrderHelpers';

/** What the lines of a record can add: only a record with lines has any. */
export async function loadLineChoices(
  objectKey: string,
  recordId: string | undefined,
): Promise<LookupOption[] | null> {
  return recordId && isSqlOrderApiName(objectKey) ? loadOrderProductOptions() : null;
}

export async function loadOrderProductOptions(): Promise<LookupOption[]> {
  try {
    const listed = await listRecords({
      apiName: 'Product',
      page: 1,
      pageSize: 100,
      legacy: 'offset',
      sort: ['-createdAt'],
    });
    return listed.items.map((record) => ({
      value: record.id,
      label: recordName(record),
      ...optionFacts(record.data as Record<string, unknown> | undefined),
    }));
  } catch {
    // Without them the field still searches.
    return [];
  }
}
