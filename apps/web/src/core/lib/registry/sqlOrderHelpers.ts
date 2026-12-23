// ---------------------------------------------------------------------------
// sqlOrderHelpers.ts — pure Order/SQL helpers safe for Client Components.
// Keep backServerFetch / next/headers out of this module.
// ---------------------------------------------------------------------------

import type { OrderDto, OrderItemInput, OrderLineDto } from '@vantegrate/api-types';
import {
  CustomObjectError,
  type RecordEnvelope,
} from '@/core/types/customObjects';

export function isSqlOrderApiName(apiName: string): boolean {
  return apiName.trim().replace(/__c$/i, '').toLowerCase() === 'order';
}

/**
 * Pedido form fields the operator must not fill. Name is assigned as
 * `Pedido {id}` after insert; product/qty live on order_items lines.
 */
export function isSqlOrderFormOmittedField(apiName: string): boolean {
  const key = apiName.trim().toLowerCase();
  return key === 'name' || key === 'productid' || key === 'qty';
}

/** Rust `OrderLineDto` / `OrderDto` (typeshare): the order record plus `items` and `totalCents`. */
export type SqlOrderItem = OrderLineDto;
export type SqlOrder = OrderDto;

/**
 * Render a `SqlOrder.orderNumber` for the UI. Today the helper is a
 * passthrough — the backend already returns a clean, shareable reference —
 * but centralising the rule means a future change (prefix stripping, locale
 * digits, hash short codes) lands in one place. Non-string / empty inputs
 * collapse to `''` so a malformed payload never crashes the list surface.
 */
export function formatOrderRef(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

/** What an order is called: its number, else the `Name` it stores. */
export function orderName(data: Record<string, unknown>): string {
  return formatOrderRef(data.orderNumber) || formatOrderRef(data.Name);
}

function orderData(order: SqlOrder): Record<string, unknown> {
  return order.data !== null && typeof order.data === 'object'
    ? (order.data as Record<string, unknown>)
    : {};
}

/**
 * Rust `OrderDto` -> `RecordEnvelope`. `data` holds only what FLS lets the caller read (it can
 * lack `customerId`/`notes`); `orderNumber` and `status` are read-only members of `data`. Lines,
 * the total and the shortage ride on `data.items` / `data.totalCents` / `data.stockShort` for the
 * detail and related lists.
 */
export function sqlOrderToEnvelope(order: SqlOrder): RecordEnvelope {
  const data = orderData(order);
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    id: order.id,
    objectId: order.objectId,
    data: {
      ...data,
      // `Name` is the primary list-column key (recordDisplayLabel prefers it): the order number.
      Name: orderName(data),
      items: items.map((i) => ({ ...i })),
      stockShort: order.stockShort,
      // `null` for an old order that mixes currencies: read `totals`.
      totalCents: order.totalCents ?? null,
      totals: order.totals,
      currency: order.currency,
    },
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    deletedAt: order.deletedAt ?? null,
    createdBy: order.ownerId ?? '',
    lastModifiedBy: order.lastModifiedBy ?? '',
  };
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readUuid(value: unknown, label: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!UUID_RE.test(trimmed)) {
    throw new CustomObjectError(
      400,
      'VALIDATION',
      `${label} debe ser un UUID válido.`,
    );
  }
  return trimmed;
}

function readQty(value: unknown): number {
  if (value == null || value === '') return 1;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) {
    throw new CustomObjectError(
      400,
      'VALIDATION',
      'La cantidad debe ser un entero mayor a 0.',
    );
  }
  return n;
}

function parseItemsInput(
  data: Record<string, unknown>,
): OrderItemInput[] {
  const raw = data.items;
  let list: unknown[] = [];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      throw new CustomObjectError(
        400,
        'VALIDATION',
        'Los productos del pedido no tienen un formato válido.',
      );
    }
  } else if (Array.isArray(raw)) {
    list = raw;
  }

  if (list.length > 200) {
    throw new CustomObjectError(
      400,
      'VALIDATION',
      'Un pedido admite hasta 200 productos.',
    );
  }
  if (list.length > 0) {
    return list.map((entry, index) => {
      if (!entry || typeof entry !== 'object') {
        throw new CustomObjectError(
          400,
          'VALIDATION',
          `La línea ${index + 1} del pedido no es válida.`,
        );
      }
      const row = entry as Record<string, unknown>;
      const productId = readUuid(row.productId, 'Producto');
      if (!productId) {
        throw new CustomObjectError(
          400,
          'VALIDATION',
          `La línea ${index + 1} necesita un producto.`,
        );
      }
      return { productId, qty: readQty(row.qty) };
    });
  }

  // Legacy single-product form (productId + qty).
  const productId = readUuid(data.productId, 'Producto');
  if (!productId) {
    throw new CustomObjectError(
      400,
      'VALIDATION',
      'El pedido necesita al menos un producto.',
    );
  }
  return [{ productId, qty: readQty(data.qty) }];
}

/** The eight actions of `POST /api/v1/objects/Order/records/{id}/actions/{action}`. */
export const ORDER_ACTIONS = [
  'confirm',
  'ship',
  'deliver',
  'cancel',
  'rollback',
  'add-item',
  'remove-item',
  'set-qty',
] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];
/** Actions that change the status (no body). */
export type OrderStatusAction = Exclude<OrderAction, 'add-item' | 'remove-item' | 'set-qty'>;

export function isOrderAction(value: string): value is OrderAction {
  return (ORDER_ACTIONS as readonly string[]).includes(value);
}

const ORDER_STATUS_ACTIONS = {
  confirmado: 'confirm',
  enviado: 'ship',
  entregado: 'deliver',
  cancelado: 'cancel',
  borrador: 'rollback',
} as const;

/** Backend path (under /api/v1) of one order action; the id is always encoded. */
export function sqlOrderActionPath(id: string, action: OrderAction): string {
  return `/objects/Order/records/${encodeURIComponent(id)}/actions/${action}`;
}

/**
 * Pedidos change status via action POSTs, not PATCH (status is read-only there).
 * Unknown targets throw before hitting the API.
 */
export function sqlOrderStatusTransitionPath(
  id: string,
  nextStatus: string,
): string {
  const key = nextStatus.trim().toLowerCase();
  const action =
    ORDER_STATUS_ACTIONS[key as keyof typeof ORDER_STATUS_ACTIONS] ?? null;
  if (!action) {
    throw new CustomObjectError(
      409,
      'INVALID_STATE_TRANSITION',
      'Ese estado no se puede aplicar a un pedido.',
    );
  }
  return sqlOrderActionPath(id, action);
}

const EDIT_GRANT = 'orders:edit';
const MODIFY_ALL_GRANT = 'orders:modify_all';

const NEXT_ACTIONS: Record<string, readonly OrderStatusAction[]> = {
  borrador: ['confirm', 'cancel'],
  confirmado: ['ship', 'cancel', 'rollback'],
  enviado: ['deliver'],
};

/** The actions that move an order forward; cancelling and going back are not the next step. */
export function isNextOrderStep(action: OrderStatusAction): boolean {
  return action === 'confirm' || action === 'ship' || action === 'deliver';
}

/**
 * Status actions to show for an order in `status`, given the caller's effective `/me` grants.
 * Fail-closed: no `orders:edit` (or unknown grants) shows nothing, and `rollback` also needs
 * `orders:modify_all` (T57). The backend repeats every check; this only avoids dead buttons.
 */
export function availableOrderActions(
  status: unknown,
  grants: readonly string[] | null | undefined,
): OrderStatusAction[] {
  if (typeof status !== 'string' || !Array.isArray(grants)) return [];
  if (!grants.includes(EDIT_GRANT)) return [];
  return (NEXT_ACTIONS[status.trim().toLowerCase()] ?? []).filter(
    (action) => action !== 'rollback' || grants.includes(MODIFY_ALL_GRANT),
  );
}

/**
 * Members of an order that are not typed into it: the server's, the lines and what the screens
 * compute. Every other one is a field of the object (standard or of the tenant), which the server
 * validates.
 */
const NOT_ORDER_FIELDS: ReadonlySet<string> = new Set([
  'Name', 'customerId', 'notes', 'status', 'orderNumber', 'cancelReason', 'items', 'productId',
  'qty', 'currency', 'totals', 'totalCents', 'lineCount', 'stockShort',
]);

/** The other fields written, an emptied one as null. */
function orderFields(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(data)) {
    if (!NOT_ORDER_FIELDS.has(name)) out[name] = value === '' ? null : value;
  }
  return out;
}

/** Body of `POST /objects/Order/records`: `{data, items}`; `status`/`orderNumber` are read-only. */
export function buildSqlOrderCreateBody(data: Record<string, unknown>): {
  data: { customerId: string; notes?: string } & Record<string, unknown>;
  items: OrderItemInput[];
} {
  const customerId = readUuid(data.customerId, 'Cliente');
  if (!customerId) {
    throw new CustomObjectError(
      400,
      'VALIDATION',
      'El pedido necesita un cliente.',
    );
  }
  const items = parseItemsInput(data);
  const notes =
    typeof data.notes === 'string' && data.notes.trim().length > 0
      ? data.notes.trim()
      : undefined;
  const filled = Object.fromEntries(
    Object.entries(orderFields(data)).filter(([, value]) => value != null),
  );
  return {
    data: { customerId, ...(notes ? { notes } : {}), ...filled },
    items,
  };
}

/** Lines go through the actions; the status and the cancellation reason too. */
export function buildSqlOrderPatchBody(data: Record<string, unknown>): {
  data: Record<string, unknown>;
} {
  const out = orderFields(data);
  for (const key of ['customerId', 'notes'] as const) {
    if (!(key in data)) continue;
    const value = data[key];
    if (key === 'customerId') {
      out.customerId = readUuid(value, 'Cliente');
      if (out.customerId === null) {
        throw new CustomObjectError(400, 'VALIDATION', 'El pedido necesita un cliente.');
      }
    } else {
      out.notes = typeof value === 'string' ? value : null;
    }
  }
  if (Object.keys(out).length === 0) {
    throw new CustomObjectError(400, 'EMPTY_PATCH', 'No hay campos para actualizar.');
  }
  return { data: out };
}
