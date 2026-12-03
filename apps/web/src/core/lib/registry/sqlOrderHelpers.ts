// ---------------------------------------------------------------------------
// sqlOrderHelpers.ts — pure Order/SQL helpers safe for Client Components.
// Keep backServerFetch / next/headers out of this module.
// ---------------------------------------------------------------------------

import {
  CustomObjectError,
  type RecordEnvelope,
} from '@/custom/types/customObjects';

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

export type SqlOrderItem = {
  id?: string;
  productId: string;
  qty: number;
  unitPriceCents?: number;
};

export type SqlOrder = {
  id: string;
  /** Human-readable reference (e.g. `ORD-2026-042`). Set by the backend. */
  orderNumber: string;
  customerId: string;
  status: string;
  notes?: string | null;
  ownerId?: string;
  createdAt: string | Date;
  updatedAt: string | Date;
  items?: SqlOrderItem[];
};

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

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function sqlOrderToEnvelope(
  order: SqlOrder,
  opts?: { productId?: string },
): RecordEnvelope {
  const items = order.items ?? [];
  const focus = opts?.productId
    ? items.filter((i) => i.productId === opts.productId)
    : items;
  // When listing Pedidos under a Producto, keep a scoped qty for that line.
  // On the Pedido itself, lines live in `items` (M2M via order_items).
  const scopedQty = focus.reduce((sum, i) => sum + i.qty, 0);
  const orderNumber = formatOrderRef(order.orderNumber);
  return {
    id: order.id,
    objectId: 'sql:orders',
    data: {
      // `Name` is the primary list-column key (recordDisplayLabel prefers it).
      // Bind it to the readable orderNumber so the UUID-based display that
      // used to live here (`Pedido aaaaaaaa`) is replaced everywhere.
      Name: orderNumber,
      orderNumber,
      customerId: order.customerId,
      status: order.status,
      notes: order.notes ?? null,
      items: items.map((i) => ({
        ...(i.id ? { id: i.id } : {}),
        productId: i.productId,
        qty: i.qty,
        ...(typeof i.unitPriceCents === 'number'
          ? { unitPriceCents: i.unitPriceCents }
          : {}),
      })),
      ...(opts?.productId
        ? {
            productId: opts.productId,
            qty: scopedQty > 0 ? scopedQty : null,
          }
        : {}),
    },
    createdAt: toIso(order.createdAt),
    updatedAt: toIso(order.updatedAt),
    deletedAt: null,
    createdBy: order.ownerId ?? '',
    lastModifiedBy: order.ownerId ?? '',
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
): Array<{ productId: string; qty: number }> {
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

const ORDER_STATUS_ACTIONS = {
  confirmado: 'confirm',
  enviado: 'ship',
  entregado: 'deliver',
  cancelado: 'cancel',
borrador: 'rollback',
    } as const;

/**
 * Pedidos change status via transition POSTs, not CO PATCH.
 * Invalid targets (e.g. back to borrador) throw before hitting the API.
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
  return `/orders/${encodeURIComponent(id)}/${action}`;
}

/** Map EntityForm Order fields onto SQL POST /api/orders. */
export function buildSqlOrderCreateBody(data: Record<string, unknown>): {
  customerId: string;
  notes?: string;
  items: Array<{ productId: string; qty: number }>;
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
  return {
    customerId,
    items,
    ...(notes ? { notes } : {}),
  };
}
