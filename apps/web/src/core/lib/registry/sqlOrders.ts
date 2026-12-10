// ---------------------------------------------------------------------------
// sqlOrders.ts — server-side Order I/O against the Rust records API (T57):
// an Order is a record of the builtin `Order` object, lines live in order_items
// and come back as `items` on GET/POST/PATCH and on every action. Pure helpers
// live in sqlOrderHelpers (safe for clients).
// ---------------------------------------------------------------------------

import { redirect } from 'next/navigation';
import type { OrderDto, OrderItemInput, RemoveOrderItemRequest } from '@vantegrate/api-types';
import { backServerFetch } from '@/core/lib/backServerFetch';
import { CustomObjectError, type RecordEnvelope } from '@/custom/types/customObjects';
import { RELATED_LIST_PAGE_SIZE } from './relatedLists.types';
import {
  buildSqlOrderCreateBody,
  buildSqlOrderPatchBody,
  sqlOrderActionPath,
  sqlOrderToEnvelope,
  type OrderAction,
  type SqlOrder,
} from './sqlOrderHelpers';

export {
  buildSqlOrderCreateBody,
  buildSqlOrderPatchBody,
  formatOrderRef,
  isSqlOrderApiName,
  sqlOrderActionPath,
  sqlOrderStatusTransitionPath,
  sqlOrderToEnvelope,
  type SqlOrder,
  type SqlOrderItem,
} from './sqlOrderHelpers';

/**
 * backServerFetch throws `Error('backend returned <status>: <problem json>')`; decode it into a
 * CustomObjectError (code kept, so the UI can show its Spanish copy). A 401 bounces through
 * logout, like every other data-plane call.
 */
async function orderFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await backServerFetch<T>(path, init);
  } catch (err: unknown) {
    if (err instanceof Error) {
      const match = err.message.match(/backend returned (\d+): ([\s\S]+)/);
      if (match) {
        let decoded: CustomObjectError | null = null;
        try {
          decoded = CustomObjectError.fromProblem(parseInt(match[1], 10), JSON.parse(match[2]));
        } catch {
          decoded = null;
        }
        if (decoded) {
          if (decoded.statusCode === 401 || decoded.code === 'UNAUTHORIZED') {
            redirect('/api/auth/logout');
          }
          throw decoded;
        }
      }
    }
    throw err;
  }
}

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
  /**
   * Unsupported: order lines live in order_items and Rust has no productId filter (backend gap).
   * Passing it throws instead of answering an unfiltered list.
   */
  productId?: string;
  status?: string;
}): Promise<import('@/custom/types/customObjects').RecordListEnvelope> {
  if (input.productId) {
    throw new CustomObjectError(
      501,
      'ORDER_PRODUCT_FILTER_UNSUPPORTED',
      'El backend no filtra pedidos por producto.',
    );
  }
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

  const result = await orderFetch<{
    items?: RecordEnvelope[];
    total?: number;
    page?: number;
    pageSize?: number;
    nextCursor?: string | null;
  }>(`/objects/Order/records?${qs}`);
  // The list answers plain records (no lines), FLS-shaped: fill what Rust omits.
  const items: RecordEnvelope[] = (Array.isArray(result?.items) ? result.items : []).map(
    (row) => {
      const data = row.data !== null && typeof row.data === 'object' ? row.data : {};
      return {
        ...row,
        data: { Name: (data as Record<string, unknown>).orderNumber ?? '', ...data },
        deletedAt: row.deletedAt ?? null,
        createdBy: row.createdBy ?? row.ownerId ?? '',
        lastModifiedBy: row.lastModifiedBy ?? '',
      };
    },
  );
  const total = typeof result?.total === 'number' ? result.total : items.length;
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

export async function getSqlOrderRaw(id: string): Promise<SqlOrder> {
  return orderFetch<SqlOrder>(`/objects/Order/records/${encodeURIComponent(id)}`);
}

export async function getSqlOrder(id: string): Promise<RecordEnvelope> {
  return sqlOrderToEnvelope(await getSqlOrderRaw(id));
}

/** `POST /objects/Order/records` with `{data, items}` (customerId required, 1-200 lines). */
export async function createSqlOrder(input: Record<string, unknown>): Promise<RecordEnvelope> {
  const created = await orderFetch<OrderDto>('/objects/Order/records', {
    method: 'POST',
    body: JSON.stringify(buildSqlOrderCreateBody(input)),
  });
  return sqlOrderToEnvelope(created);
}

/** `PATCH /objects/Order/records/{id}`: only `customerId` and `notes` (status/lines are actions). */
export async function patchSqlOrder(
  id: string,
  input: Record<string, unknown>,
): Promise<RecordEnvelope> {
  const updated = await orderFetch<OrderDto>(
    `/objects/Order/records/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(buildSqlOrderPatchBody(input)) },
  );
  return sqlOrderToEnvelope(updated);
}

/** One of the seven actions; status actions send no body. */
export async function runSqlOrderAction(
  orderId: string,
  action: OrderAction,
  body?: OrderItemInput | RemoveOrderItemRequest,
): Promise<SqlOrder> {
  return orderFetch<SqlOrder>(sqlOrderActionPath(orderId, action), {
    method: 'POST',
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export function addSqlOrderItem(orderId: string, item: OrderItemInput): Promise<SqlOrder> {
  return runSqlOrderAction(orderId, 'add-item', item);
}

export function removeSqlOrderItem(orderId: string, itemId: string): Promise<SqlOrder> {
  return runSqlOrderAction(orderId, 'remove-item', { itemId });
}
