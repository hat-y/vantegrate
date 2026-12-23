'use client';

/**
 * Multi-product line editor for Pedido create/edit forms.
 * Writes a JSON `items` hidden field consumed by buildSqlOrderCreateBody.
 *
 * Lives outside `src/core/components/entity/` so the architectural guard
 * (PR5a / OBJ-POLISH-ARCH-001) cannot flag Order-specific UI as a
 * per-object leak in the generic entity boundary. The seam that mounts
 * this editor is `EntityExtension` (the closed-union sibling).
 */

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import LookupField from '@/core/components/forms/LookupField';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import { currencyBlocked, formatCents, otherCurrencyReason } from '@/core/lib/money';
import type { FieldDefinition } from '@/core/types/customObjects';
import {
  newOrderLineDraft,
  parseOrderLinesFromRecord,
  type OrderLineDraft,
} from '@/core/lib/registry/useExcludedFields';
import { QuantityInput } from '@/core/components/forms/QuantityInput';

// Re-export for callers that previously imported these from
// `core/components/entity/OrderLineItemsEditor`. They now live next to
// `useExcludedFields` so the registry is the single source of truth.
export { newOrderLineDraft, parseOrderLinesFromRecord, type OrderLineDraft };

const PRODUCT_LOOKUP_FIELD: FieldDefinition = {
  id: 'order-line-productId',
  objectId: 'sql:orders',
  apiName: 'productId',
  label: 'Producto',
  kind: 'lookup',
  required: true,
  isUnique: false,
  defaultValue: null,
  config: { targetObjectKey: 'Product' },
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
};

export interface OrderLineItemsEditorProps {
  lines: OrderLineDraft[];
  onChange: (next: OrderLineDraft[]) => void;
  lookupOptions?: LookupOption[];
  disabled?: boolean;
  /** What the server refused about one line. */
  lineError?: { key: string; message: string };
}

export default function OrderLineItemsEditor({
  lines,
  onChange,
  lookupOptions = [],
  disabled = false,
  lineError,
}: OrderLineItemsEditorProps) {
  // A product found by searching is not in `lookupOptions`: its price comes with the pick.
  const [picked, setPicked] = useState<Record<string, LookupOption>>({});
  const known = (productId: string) => picked[productId] ?? lookupOptions.find((o) => o.value === productId);
  const currencyOf = (line: OrderLineDraft) => line.currency ?? known(line.productId)?.currency;
  const currenciesOf = (list: OrderLineDraft[]) => [
    ...new Set(list.filter((l) => l.productId).flatMap((l) => currencyOf(l) ?? [])),
  ];
  const reason = lines.length > 1 ? otherCurrencyReason(currenciesOf(lines)) : undefined;

  function updateLine(key: string, patch: Partial<OrderLineDraft>) {
    onChange(
      lines.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  }

  function removeLine(key: string) {
    // The Pedido form requires ≥1 product (validated server-side in
    // buildSqlOrderCreateBody — "El pedido necesita al menos un producto").
    // When the user clicks trash on the only line we replace it with an
    // empty draft rather than removing it; the cleared state is surfaced
    // with a hint under the row (see isCleared render below).
    if (lines.length <= 1) {
      onChange([newOrderLineDraft()]);
      return;
    }
    onChange(lines.filter((line) => line.key !== key));
  }

  const payload = lines
    .filter((line) => line.productId.trim().length > 0)
    .map((line) => ({
      productId: line.productId.trim(),
      qty: line.qty > 0 ? line.qty : 1,
    }));

  return (
    <div
      className="sm:col-span-2 space-y-3 rounded-lg border border-border-subtle bg-surface-workspace/40 p-4"
      data-testid="order-line-items-editor"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold tracking-tight text-text-main">Productos</p>
          <p className="text-xs text-text-muted">
            Un pedido puede incluir varios productos.
          </p>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange([...lines, newOrderLineDraft()])}
          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary-soft disabled:opacity-50"
          data-testid="order-line-add"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Agregar producto
        </button>
      </div>

      {reason ? <p className="max-w-[56ch] text-sm text-text-muted">{reason}</p> : null}

      <ul className="space-y-2">
        {lines.map((line, index) => {
          const isOnlyLine = lines.length === 1;
          const isCleared = isOnlyLine && line.productId.trim().length === 0;
          const others = currenciesOf(lines.filter((other) => other.key !== line.key));
          const price = line.priceCents ?? known(line.productId)?.priceCents;
          return (
            <li
              key={line.key}
              className="grid grid-cols-1 sm:grid-cols-[1fr_7rem_auto] gap-2 items-start"
              data-testid={`order-line-row-${index}`}
            >
              <div className="min-w-0 space-y-1">
                <span className="text-xs font-semibold tracking-tight text-text-muted">
                  Producto {index + 1}
                </span>
                <LookupField
                  field={PRODUCT_LOOKUP_FIELD}
                  value={line.productId}
                  options={lookupOptions}
                  error={lineError?.key === line.key ? lineError.message : undefined}
                  detailOf={(o) => (o.priceCents === undefined ? undefined : formatCents(o.priceCents, o.currency))}
                  isBlocked={(o) => currencyBlocked(o.currency, others)}
                  onPick={(o) => setPicked((all) => ({ ...all, [o.value]: o }))}
                  onChange={(next) =>
                    updateLine(line.key, { productId: next, currency: undefined, priceCents: undefined })
                  }
                />
                {line.productId && price !== undefined ? (
                  <p className="text-xs tabular-nums text-text-muted">
                    {`Precio: ${formatCents(price, currencyOf(line))}`}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={`order-line-qty-${line.key}`}
                  className="text-xs font-semibold tracking-tight text-text-muted"
                >
                  Cantidad
                </label>
                <QuantityInput
                  id={`order-line-qty-${line.key}`}
                  value={line.qty}
                  disabled={disabled}
                  onCommit={(next: number) => updateLine(line.key, { qty: next })}
                />
              </div>
              <button
                type="button"
                disabled={disabled}
                title={isOnlyLine ? 'Limpiar producto' : 'Quitar producto'}
                aria-label={isOnlyLine ? `Limpiar producto ${index + 1}` : `Quitar producto ${index + 1}`}
                onClick={() => removeLine(line.key)}
                className="inline-flex h-11 w-11 self-center items-center justify-center rounded-md text-text-muted hover:bg-status-danger-soft hover:text-status-danger disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
              {isCleared ? (
                <p
                  className="col-span-full text-xs text-text-muted"
                  data-testid={`order-line-required-hint-${index}`}
                >
                  Producto requerido — agregá uno para guardar el pedido.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <input type="hidden" name="items" value={JSON.stringify(payload)} readOnly />
    </div>
  );
}
