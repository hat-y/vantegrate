'use server';

import { hydrateLookupFieldOptions, listFields } from '@/custom/lib/customObjectsClient';

export type FilterLookupOptions = Record<string, Array<{ value: string; label: string }>>;

/**
 * Server action backing the filter panel: resolves the lookup options of ONE
 * field when the user picks it and the list did not hydrate it (a hidden
 * reference column is cold on page load on purpose). Never throws: a failing
 * lookup yields `{}` and the panel keeps its plain text input.
 */
export async function loadFilterLookupOptions(input: {
  objectKey: string;
  fieldApiName: string;
}): Promise<FilterLookupOptions> {
  try {
    const fields = await listFields(input.objectKey);
    const field = fields.find((f) => f.apiName === input.fieldApiName);
    if (!field) return {};
    return await hydrateLookupFieldOptions([field], []);
  } catch {
    return {};
  }
}
