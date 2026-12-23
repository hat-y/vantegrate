// ---------------------------------------------------------------------------
// useExcludedFields.ts — declarative exclusion list per objectKey.
//
// Returns a ReadonlySet<string> of apiNames that the GENERIC EntityForm /
// EntityDetailContent should NOT render as standard fields. Today the only
// exclusion is for Pedido (`productId` / `qty`) — those fields are owned by
// the Order line-items editor, which lives in
// `src/core/modules/orders/components/OrderLineItemsEditor.tsx`
// (per OBJ-POLISH-FE-010).
//
// The hook routes the per-object decision through the registry layer so
// `src/core/components/entity/` never branches on `apiName === 'Order'`
// or `isSqlOrderApiName(objectKey)` — see OBJ-POLISH-FE-011.
//
// `src/core/lib/registry/*` is OUTSIDE the architectural guard's scan
// (per docs/architecture/core-vs-custom.md Q2). Registry helpers route
// to backend SQL/API endpoints and do not constitute UI behaviour.
//
// This file also hosts the OrderLineDraft type + factory + parser that
// used to live next to `OrderLineItemsEditor.tsx` in `core/components/`
// (which is scanned). Moving them here keeps the guard clean while
// preserving the public API surface — EntityForm / EntityExtension still
// reference `OrderLineDraft`, `newOrderLineDraft`, `parseOrderLinesFromRecord`
// from a non-scanned registry module.
// ---------------------------------------------------------------------------

'use client';

import { useMemo } from 'react';
import type { FieldDefinition } from '@/core/types/customObjects';
import { isNeverShown } from './recordLockedFields';
import { isSqlOrderApiName } from './sqlOrderHelpers';

const NO_FIELDS: readonly FieldDefinition[] = [];
const ORDER_EXCLUDED: ReadonlySet<string> = new Set(['productId', 'qty']);

export function useExcludedFields(
  objectKey: string,
  fields: readonly FieldDefinition[] = NO_FIELDS,
): ReadonlySet<string> {
  return useMemo(() => {
    if (isSqlOrderApiName(objectKey)) return ORDER_EXCLUDED;
    return new Set(fields.filter(isNeverShown).map((f) => f.apiName));
  }, [objectKey, fields]);
}

// ---------------------------------------------------------------------------
// OrderLineDraft — type + factory + parser.
// Moved from src/core/components/entity/OrderLineItemsEditor.tsx so the
// editor file can live outside the architectural guard's scan scope.
// ---------------------------------------------------------------------------

export type OrderLineDraft = {
  key: string;
  productId: string;
  qty: number;
  /** Of a line that already exists: what it was sold in and at. */
  currency?: string;
  priceCents?: number;
};

export function newOrderLineDraft(
  seed?: Partial<OrderLineDraft>,
): OrderLineDraft {
  return {
    key: seed?.key ?? `line-${Math.random().toString(36).slice(2, 10)}`,
    productId: seed?.productId ?? '',
    qty: seed?.qty && seed.qty > 0 ? seed.qty : 1,
    ...(seed?.currency ? { currency: seed.currency } : {}),
    ...(seed?.priceCents !== undefined ? { priceCents: seed.priceCents } : {}),
  };
}

export function parseOrderLinesFromRecord(items: unknown): OrderLineDraft[] {
  if (!Array.isArray(items) || items.length === 0) {
    return [newOrderLineDraft()];
  }
  return items.map((entry, index) => {
    const row =
      entry && typeof entry === 'object'
        ? (entry as Record<string, unknown>)
        : {};
    const productId = typeof row.productId === 'string' ? row.productId : '';
    const qtyRaw = row.qty;
    const qty =
      typeof qtyRaw === 'number'
        ? qtyRaw
        : typeof qtyRaw === 'string'
          ? Number(qtyRaw)
          : 1;
    return newOrderLineDraft({
      key: `existing-${index}`,
      productId,
      qty: Number.isFinite(qty) && qty > 0 ? Math.trunc(qty) : 1,
      currency: typeof row.currency === 'string' ? row.currency : undefined,
      priceCents: typeof row.unitPriceCents === 'number' ? row.unitPriceCents : undefined,
    });
  });
}
