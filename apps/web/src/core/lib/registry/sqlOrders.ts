// ---------------------------------------------------------------------------
// sqlOrders.ts — server-side SQL `/api/orders` I/O for Relacionados and
// EntityScreen. Pure helpers live in sqlOrderHelpers (safe for clients).
// ---------------------------------------------------------------------------

import { backServerFetch } from '@/core/lib/backServerFetch';
import type { RecordEnvelope } from '@/custom/types/customObjects';
import { RELATED_LIST_PAGE_SIZE } from './relatedLists.types';
import {
  sqlOrderToEnvelope,
  type SqlOrder,
} from './sqlOrderHelpers';

export {
  buildSqlOrderCreateBody,
  formatOrderRef,
  isSqlOrderApiName,
  sqlOrderStatusTransitionPath,
  sqlOrderToEnvelope,
  type SqlOrder,
  type SqlOrderItem,
} from './sqlOrderHelpers';

export async function listSqlOrders(input: {
  page?: number;
  pageSize?: number;
  limit?: number;
  cursor?: string;
  legacy?: 'offset';
  total?: boolean;
  q?: string;
  sort?: string[];
  filter?: Record<string, unknown>;
  filterLogic?: string;
  customerId?: string;
  productId?: string;
  status?: string;
}): Promise<import('@/custom/types/customObjects').RecordListEnvelope> {
  const legacyMode = input.legacy === 'offset';
  const qs = new URLSearchParams();

  // Mode dispatch (mirrors the CO endpoint's PR2b D3 + PR3a D1 contract):
  //   - Legacy: emit ?page + ?pageSize + ?legacy=offset.
  //   - Cursor (default): emit ?limit + ?cursor.
  //   - ?q= is emitted in both modes when non-empty; the backend ignores it
  //     in legacy mode (Design D1).
  if (legacyMode) {
    const page = input.page && input.page > 0 ? input.page : 1;
    const pageSize =
      input.pageSize && input.pageSize > 0
        ? input.pageSize
        : RELATED_LIST_PAGE_SIZE;
    qs.set('page', String(page));
    qs.set('pageSize', String(pageSize));
    qs.set('legacy', 'offset');
  } else {
    const limit =
      input.limit && input.limit > 0 ? input.limit : RELATED_LIST_PAGE_SIZE;
    qs.set('limit', String(limit));
    if (input.cursor) qs.set('cursor', input.cursor);
  }

  if (input.total === true) qs.set('total', 'true');

  if (input.q && input.q.trim().length > 0) qs.set('q', input.q.trim());

  if (input.sort && input.sort.length > 0) qs.set('sort', input.sort.join(','));

  // Unified `filter[...]` keys (operator-aware). PR1 shorthand keys
  // (customerId/productId/status) are folded into the same set so the
  // backend's `parseFilterParams` sees them as `filter[status]=borrador` etc.
  const filterEntries: Record<string, string> = {};
  if (input.customerId) filterEntries.customerId = String(input.customerId);
  if (input.productId) filterEntries.productId = String(input.productId);
  if (input.status) filterEntries.status = String(input.status);
  for (const [k, v] of Object.entries(input.filter ?? {})) {
    const bare = k.replace(/__c(?=__\w+|$)/g, '');
    filterEntries[bare] = String(v);
  }
  for (const [bare, val] of Object.entries(filterEntries)) {
    qs.append(`filter[${bare}]`, val);
  }

  if (input.filterLogic && input.filterLogic.trim()) {
    qs.set('filterLogic', input.filterLogic.trim());
  }

  const result = await backServerFetch<{
    items?: SqlOrder[];
    total?: number;
    page?: number;
    pageSize?: number;
    nextCursor?: string | null;
  }>(`/orders?${qs}`);
  const rows = Array.isArray(result?.items) ? result.items : [];
  const total = typeof result?.total === 'number' ? result.total : rows.length;
  const items = rows.map((row) =>
    sqlOrderToEnvelope(row, { productId: input.productId }),
  );
  if (legacyMode) {
    return {
      items,
      total,
      page: typeof result?.page === 'number' ? result.page : (input.page ?? 1),
      pageSize:
        typeof result?.pageSize === 'number'
          ? result.pageSize
          : (input.pageSize ?? RELATED_LIST_PAGE_SIZE),
    };
  }
  return {
    items,
    nextCursor: typeof result?.nextCursor === 'string' ? result.nextCursor : null,
    pageSize:
      typeof result?.pageSize === 'number'
        ? result.pageSize
        : (input.limit ?? RELATED_LIST_PAGE_SIZE),
    ...(typeof result?.total === 'number' ? { total: result.total } : {}),
  };
}

export async function getSqlOrder(id: string): Promise<RecordEnvelope> {
  const order = await backServerFetch<SqlOrder>(
    `/orders/${encodeURIComponent(id)}`,
  );
  return sqlOrderToEnvelope(order);
}

export async function getSqlOrderRaw(id: string): Promise<SqlOrder> {
  return backServerFetch<SqlOrder>(`/orders/${encodeURIComponent(id)}`);
}

export async function addSqlOrderItem(
  orderId: string,
  item: { productId: string; qty: number },
): Promise<SqlOrder> {
  return backServerFetch<SqlOrder>(
    `/orders/${encodeURIComponent(orderId)}/items`,
    {
      method: 'POST',
      body: JSON.stringify(item),
    },
  );
}

export async function deleteSqlOrderItem(
  orderId: string,
  itemId: string,
): Promise<void> {
  await backServerFetch(
    `/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
  );
}
