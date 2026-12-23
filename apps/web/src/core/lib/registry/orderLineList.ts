import type { OrderCurrencyTotalDto, OrderLineDto } from '@vantegrate/api-types';
import { LOOKUP_FAILED } from './lookupNames';
import type { RelatedListPayload } from './relatedLists.types';

/**
 * The list of an order's lines in «Relacionados» as the record page holds them now: the server
 * loaded it once, and «Detalles» changes the lines without loading the page again.
 */
export function withOrderLines(
  lists: RelatedListPayload[],
  data: Record<string, unknown>,
): RelatedListPayload[] {
  return lists.map((list) => {
    if (list.definition.kind !== 'order-items' || list.loadError || !Array.isArray(data.items)) {
      return list;
    }
    const lines = data.items as OrderLineDto[];
    const loaded = new Map(list.items.map((item) => [item.data.productId, item]));
    const items = lines.map((line) => {
      const before = loaded.get(line.productId);
      const name = line.productName ?? before?.data.Name ?? LOOKUP_FAILED;
      return {
        id: line.id,
        objectId: 'sql:order_items',
        createdAt: before?.createdAt ?? '',
        updatedAt: before?.updatedAt ?? '',
        deletedAt: null,
        createdBy: before?.createdBy ?? '',
        lastModifiedBy: before?.lastModifiedBy ?? '',
        data: {
          ...before?.data,
          Name: name,
          productId: line.productId,
          qty: line.qty,
          unitPriceCents: line.unitPriceCents,
          currency: line.currency,
        },
      };
    });
    const status = data.status;
    return {
      ...list,
      definition: { ...list.definition, readOnly: typeof status === 'string' && status !== 'borrador' },
      items,
      total: items.length,
      totals: data.totals as OrderCurrencyTotalDto[] | undefined,
    };
  });
}
