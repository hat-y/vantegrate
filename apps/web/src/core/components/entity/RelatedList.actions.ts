'use server';

import { listFields } from '@/core/lib/customObjectsClient';
import { userMessage } from '@/core/lib/errors/userError';
import { readRelatedPage, relatedLookupOptions, type RelatedPageInput } from '@/core/lib/registry/relatedPage';
import type { RelatedPageResult } from '@/core/lib/registry/relatedLists.types';
import { rethrowNavigation } from './actionErrors';

const FAILED = 'No se pudieron cargar estos registros.';

/** Another page, order, search or filter of a related list, as the signed-in person may read it. */
export async function relatedPageAction(input: RelatedPageInput): Promise<RelatedPageResult> {
  try {
    const [page, fields] = await Promise.all([readRelatedPage(input), listFields(input.childApiName)]);
    return { kind: 'ok', ...page, lookupOptions: await relatedLookupOptions(fields, page.items, input.foreignKey) };
  } catch (err) {
    rethrowNavigation(err);
    return { kind: 'error', error: userMessage(err, FAILED) };
  }
}
