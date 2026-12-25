/**
 * One page of a related list (server only): the list of the child object, held to its parent, with
 * the engine and the rules of its main list.
 */

import { hydrateLookupFieldOptions, listRecords } from '@/core/lib/customObjectsClient';
import { CustomObjectError, isCursorEnvelope, type FieldDefinition } from '@/core/types/customObjects';
import { RELATED_LIST_PAGE_SIZE, type RelatedListQuery, type RelatedPage } from './relatedLists.types';
import { isSqlOrderApiName } from './sqlOrderHelpers';

export interface RelatedPageInput {
  childApiName: string;
  /** The field of the child that points at the parent; `productId` of an order is its lines. */
  foreignKey: string;
  parentId: string;
  query: RelatedListQuery;
}

export async function readRelatedPage({
  childApiName,
  foreignKey,
  parentId,
  query,
}: RelatedPageInput): Promise<RelatedPage> {
  const byLines = isSqlOrderApiName(childApiName) && foreignKey === 'productId';
  const q = query.q?.trim();
  const listed = await listRecords({
    apiName: childApiName,
    // As the main list: offset pages, and cursor pages when searching (the offset ones ignore `q`).
    ...(q
      ? { limit: RELATED_LIST_PAGE_SIZE, cursor: query.cursor, total: true, q }
      : { page: query.page, pageSize: RELATED_LIST_PAGE_SIZE, legacy: 'offset' as const }),
    filter: { ...query.filter, ...(byLines ? {} : { [foreignKey]: parentId }) },
    sort: [query.sort ?? '-createdAt'],
    ...(byLines ? { productId: parentId } : {}),
  });
  const items = Array.isArray(listed.items) ? listed.items : [];
  const total = 'total' in listed && typeof listed.total === 'number' ? listed.total : null;
  return {
    items,
    total,
    nextCursor: isCursorEnvelope(listed) ? listed.nextCursor : null,
  };
}

/**
 * The names the rows need and the choices of the forms. `foreignKey` is every row's parent, which
 * no column shows: its name is not read row by row.
 */
export function relatedLookupOptions(
  fields: ReadonlyArray<FieldDefinition>,
  items: RelatedPage['items'],
  foreignKey: string,
) {
  return hydrateLookupFieldOptions(
    fields.filter((f) => f.isActive !== false),
    items.map((item) => ({ data: { ...item.data, [foreignKey]: null } })),
  );
}

/** A refusal: the person does not get the list at all. */
export function isDenied(err: unknown): boolean {
  return err instanceof CustomObjectError && err.statusCode === 403;
}
