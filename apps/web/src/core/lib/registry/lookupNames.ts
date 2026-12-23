/**
 * What a reference to another record says when its name could not be obtained (S17). The
 * identifier is never a stand-in: a field is a link only with a real name.
 */

import type { RecordEnvelope } from '@/core/types/customObjects';
import { recordDisplayLabel } from './recordDisplayLabel';

export const LOOKUP_DENIED = 'No tenés permiso para verlo';
export const LOOKUP_FAILED = 'No se pudo cargar el nombre';
export const LOOKUP_NAMELESS = 'Sin nombre';

/**
 * How a referenced record is called: the same title it has on its own page (name, order number,
 * …), and «Sin nombre» only when it has none. Never its identifier.
 */
export function recordName(record: Pick<RecordEnvelope, 'id' | 'data'>): string {
  const title = recordDisplayLabel(record as RecordEnvelope);
  return title === record.id ? LOOKUP_NAMELESS : title;
}

/**
 * Text for a failed read of the referenced record. The API answers 403 without read on the object
 * and 404 for a record the caller may not see: both are «no permission», so a hidden record is
 * never told apart from a missing one. Anything else is a load failure.
 */
export function lookupIssueText(err: unknown): string {
  const e = err as { status?: unknown; statusCode?: unknown } | null;
  const status = e?.statusCode ?? e?.status;
  return status === 403 || status === 404 ? LOOKUP_DENIED : LOOKUP_FAILED;
}
